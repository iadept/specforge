import {
  type ChangeDto,
  type FeatureEventDto,
  type FeatureEventKind,
  type ChangesetDetailDto,
  type ChangesetDto,
  createChangesetBody,
  type FeatureGitDoneDto,
  type FileDiffDto,
  type MergeResultDto,
  updateChangesetBody,
} from '@specforge/shared';
import { and, count, desc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireSpace } from '../auth/guards.js';
import type { Db } from '../db/index.js';
import { changeset, changesetChange, changesetEvent, type space, user } from '../db/schema.js';
import { featureDiff } from '../docs/diff.js';
import { commitMessage, createFeatureBranch, deleteFeatureBranch, renameFeatureBranch, syncFeature } from '../docs/feature-sync.js';
import { cannotSync, projectRepo } from './sync.js';
import { assertOpen, type ChangesetRow, deleteChangeset, featureState, loadChangeset, logEvent, snapshotMain, withPaths } from '../docs/feature.js';
import { conflict, HttpError } from '../errors.js';
import { MergeConflicts, mainChangesSince, mergeChangeset, rebaseChangeset } from '../docs/merge.js';
import { currentRows, syncMain } from '../sync/main.js';

const spaceParams = z.object({ id: z.string().uuid() });
const changesetParams = spaceParams.extend({ changesetId: z.string().uuid() });

type SpaceRow = typeof space.$inferSelect;
type Author = { id: string; name: string; email: string };

const changeCount = count(changesetChange.nodeId);

function listQuery(db: Db) {
  return db
    .select({ changeset, authorName: user.name, changeCount })
    .from(changeset)
    .leftJoin(user, eq(user.id, changeset.authorId))
    .leftJoin(changesetChange, eq(changesetChange.changesetId, changeset.id))
    .groupBy(changeset.id, user.name);
}

const toDto = (r: { changeset: ChangesetRow; authorName: string | null; changeCount: number }): ChangesetDto => ({
  id: r.changeset.id,
  title: r.changeset.title,
  description: r.changeset.description,
  status: r.changeset.status,
  authorId: r.changeset.authorId,
  authorName: r.authorName,
  changeCount: r.changeCount,
  gitBranch: r.changeset.gitBranch,
  branchAhead: false,
  gitState: !r.changeset.gitBranch ? 'not_in_git' : !r.changeset.gitSyncedAt || r.changeset.updatedAt > r.changeset.gitSyncedAt ? 'changed' : 'synced',
  createdAt: r.changeset.createdAt.toISOString(),
  updatedAt: r.changeset.updatedAt.toISOString(),
});

type ListRow = Parameters<typeof toDto>[0];

// У открытых фич сверяет вершину ветки в git с той, что известна фиче: коммит, добавленный в ветку мимо Specforge,
// делает фичу «changed». Git недоступен — состояние берётся только из базы, список не ломается.
async function withBranchAhead(app: FastifyInstance, s: SpaceRow, rows: ListRow[]): Promise<ChangesetDto[]> {
  const dtos = rows.map(toDto);
  const open = rows.filter((r) => r.changeset.status !== 'done' && r.changeset.gitBranch && r.changeset.headGitSha);
  if (!open.length) return dtos;
  const ahead = new Set<string>();
  try {
    const repo = await projectRepo(app, s);
    if (!repo) return dtos;
    await Promise.all(
      open.map(async (r) => {
        const head = await repo.branchHead(r.changeset.gitBranch!).catch(() => null);
        if (head && head !== r.changeset.headGitSha) ahead.add(r.changeset.id);
      }),
    );
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
  }
  return dtos.map((d) => (ahead.has(d.id) ? { ...d, gitState: 'changed', branchAhead: true } : d));
}

async function loadDto(db: Db, spaceId: string, changesetId: string) {
  await loadChangeset(db, spaceId, changesetId);
  const [row] = await listQuery(db).where(eq(changeset.id, changesetId));
  return toDto(row!);
}

// Распоряжаться фичей (статус, владелец, удаление) может любой пользователь.
async function requireFeature(request: FastifyRequest, spaceId: string, changesetId: string) {
  await requireSpace(request, spaceId);
  return loadChangeset(request.server.db, spaceId, changesetId);
}

// Done: main уходит в ветку проекта, ветка фичи удаляется (если так настроено). Ошибку git возвращаем в ответе,
// а не бросаем: слияние в main к этому моменту уже сделано. Нужен и кнопке Done, и MCP.
// null — репозитория у проекта нет, а у фичи нет ветки: правки уйдут в git синхронизацией проекта.
export async function finishInGit(app: FastifyInstance, s: SpaceRow, cs: ChangesetRow, author: Author): Promise<FeatureGitDoneDto | null> {
  const done: FeatureGitDoneDto = { sync: null, deletedBranch: null, error: null };
  try {
    const repo = await projectRepo(app, s);
    if (!repo) {
      if (!cs.gitBranch) return null;
      cannotSync(s);
    }
    done.sync = await syncMain(app.db, s.id, repo, author, { message: commitMessage(s.featureDoneCommitMessage, cs.title) });
    if (s.deleteBranchOnDone) done.deletedBranch = await deleteFeatureBranch(app.db, cs, repo);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    done.error = err.message;
  }
  return done;
}

export const changesetRoutes: FastifyPluginAsync = async (app) => {
  app.get('/spaces/:id/changesets', async (request) => {
    const { id } = spaceParams.parse(request.params);
    const s = await requireSpace(request, id);
    const rows = await listQuery(app.db).where(eq(changeset.spaceId, id)).orderBy(desc(changeset.updatedAt));
    return withBranchAhead(app, s, rows);
  });

  // Новая фича начинается от текущего состояния main: его снимок становится базой черновика.
  app.post('/spaces/:id/changesets', async (request, reply) => {
    const { id } = spaceParams.parse(request.params);
    const s = await requireSpace(request, id);
    const { title } = createChangesetBody.parse(request.body);
    const authorId = request.auth!.user.id;
    const changesetId = await app.db.transaction(async (tx) => {
      const baseSnapshotId = await snapshotMain(tx, id, authorId);
      const [created] = await tx
        .insert(changeset)
        .values({ spaceId: id, title, baseSnapshotId, authorId })
        .returning({ id: changeset.id });
      await logEvent(tx, { changesetId: created!.id, kind: 'created', actorId: authorId });
      return created!.id;
    });
    // Ветка в git создаётся сразу (если так настроено); если git недоступен, фича остаётся без ветки,
    // её создаст первая выгрузка.
    if (s.createBranchOnCreate) {
      try {
        const repo = await projectRepo(app, s);
        if (repo) await createFeatureBranch(app.db, await loadChangeset(app.db, id, changesetId), repo);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
      }
    }
    return reply.status(201).send(await loadDto(app.db, id, changesetId));
  });

  app.get('/spaces/:id/changesets/:changesetId', async (request): Promise<ChangesetDetailDto> => {
    const { id, changesetId } = changesetParams.parse(request.params);
    const s = await requireSpace(request, id);
    const cs = await loadChangeset(app.db, id, changesetId);
    const { base, changes, tree } = await featureState(app.db, cs);
    const now = new Map(tree.map((n) => [n.id, n]));
    const before = new Map(withPaths(base).map((n) => [n.id, n]));
    const list = changes
      .map((c): ChangeDto | null => {
        const n = now.get(c.nodeId) ?? before.get(c.nodeId);
        return n ? { nodeId: c.nodeId, op: c.op, kind: n.kind, path: n.path } : null;
      })
      .filter((c): c is ChangeDto => c !== null)
      .sort((a, b) => a.path.localeCompare(b.path));
    const mainChanges = mainChangesSince(base, await currentRows(app.db, id));
    const [row] = await listQuery(app.db).where(eq(changeset.id, changesetId));
    const [dto] = await withBranchAhead(app, s, [row!]);
    return { ...dto!, changes: list, mainChanges };
  });

  app.get('/spaces/:id/changesets/:changesetId/diff', async (request): Promise<FileDiffDto[]> => {
    const { id, changesetId } = changesetParams.parse(request.params);
    await requireSpace(request, id);
    return featureDiff(app.db, await loadChangeset(app.db, id, changesetId));
  });

  // История фичи, новые события сверху.
  // Выгрузка черновика в ветку фичи: запись в git проекта, поэтому только для открытой фичи.
  app.post('/spaces/:id/changesets/:changesetId/sync', async (request) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    const s = await requireSpace(request, id);
    const cs = await loadChangeset(app.db, id, changesetId);
    assertOpen(cs);
    const repo = (await projectRepo(app, s)) ?? cannotSync(s);
    const { id: authorId, name, email } = request.auth!.user;
    return syncFeature(app.db, cs, repo, { id: authorId, name, email });
  });

  app.get('/spaces/:id/changesets/:changesetId/history', async (request): Promise<FeatureEventDto[]> => {
    const { id, changesetId } = changesetParams.parse(request.params);
    await requireFeature(request, id, changesetId);
    const rows = await app.db
      .select({ event: changesetEvent, actorName: user.name })
      .from(changesetEvent)
      .leftJoin(user, eq(user.id, changesetEvent.actorId))
      .where(eq(changesetEvent.changesetId, changesetId))
      .orderBy(desc(changesetEvent.createdAt), desc(changesetEvent.id));
    return rows.map(({ event: e, actorName }): FeatureEventDto => {
      const d = e.data as { path?: string; from?: string | null; to?: string | null; count?: number };
      return {
        id: e.id,
        kind: e.kind,
        actorName,
        createdAt: e.createdAt.toISOString(),
        nodeId: e.nodeId,
        versionId: e.versionId,
        path: d.path ?? null,
        from: d.from ?? null,
        to: d.to ?? null,
        count: d.count ?? null,
      };
    });
  });

  app.patch('/spaces/:id/changesets/:changesetId', async (request) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    const cs = await requireFeature(request, id, changesetId);
    const body = updateChangesetBody.parse(request.body);
    if (cs.status === 'done') throw conflict('done', 'A done feature can’t be changed');
    // Статус меняется только по порядку Draft → In progress; Done ставит слияние в main.
    if (body.status && body.status !== cs.status && !(cs.status === 'draft' && body.status === 'in_progress')) {
      throw conflict('status_order', 'Status can only change in order: Draft, In progress, Done');
    }
    let ownerName: string | null = null;
    if (body.authorId) {
      // Владельцем фичи может быть любой активный пользователь.
      const [owner] = await app.db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(and(eq(user.id, body.authorId), eq(user.status, 'active')))
        .limit(1);
      if (!owner) throw new HttpError(400, 'invalid_owner', 'The owner must be an active user');
      ownerName = owner.name;
    }
    if (body.title && body.title !== cs.title && cs.gitBranch) {
      // Ветка переименовывается до смены названия: если git недоступен, фича не меняется.
      const repo = await projectRepo(app, await requireSpace(request, id));
      if (repo) await renameFeatureBranch(app.db, cs, body.title, repo);
    }
    if (Object.values(body).some((v) => v !== undefined)) {
      const actorId = request.auth!.user.id;
      await app.db.transaction(async (tx) => {
        const now = new Date();
        // Название не входит в файлы ветки: переименование не делает синхронизированную фичу «изменённой».
        const stillSynced = cs.gitBranch && cs.gitSyncedAt && cs.updatedAt <= cs.gitSyncedAt && Object.keys(body).every((k) => k === 'title');
        await tx
          .update(changeset)
          .set({ ...body, updatedAt: now, ...(stillSynced ? { gitSyncedAt: now } : {}) })
          .where(eq(changeset.id, changesetId));
        // В историю — только то, что действительно поменялось.
        const log = (kind: FeatureEventKind, data?: { from?: string | null; to?: string | null }) =>
          logEvent(tx, { changesetId, kind, actorId, data });
        if (body.status && body.status !== cs.status) await log('status_changed', { from: cs.status, to: body.status });
        if (body.authorId && body.authorId !== cs.authorId) {
          const [prev] = cs.authorId ? await tx.select({ name: user.name }).from(user).where(eq(user.id, cs.authorId)).limit(1) : [];
          await log('owner_changed', { from: prev?.name ?? null, to: ownerName });
        }
        if (body.description !== undefined && body.description !== cs.description) await log('description_changed');
      });
    }
    return loadDto(app.db, id, changesetId);
  });

  // Обновление от main. При конфликте фича не меняется.
  app.post('/spaces/:id/changesets/:changesetId/rebase', async (request, reply) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    await requireSpace(request, id);
    try {
      await rebaseChangeset(app.db, id, changesetId, request.auth!.user.id);
    } catch (err) {
      if (!(err instanceof MergeConflicts)) throw err;
      return reply.status(409).send({ error: 'merge_conflict', message: err.message, conflicts: err.conflicts });
    }
    return loadDto(app.db, id, changesetId);
  });

  // Done — слияние в main: любой пользователь. Если у проекта есть репозиторий, main сразу выгружается
  // в ветку проекта, а ветка фичи удаляется (если так настроено).
  app.post('/spaces/:id/changesets/:changesetId/merge', async (request, reply) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    const s = await requireSpace(request, id);
    try {
      await mergeChangeset(app.db, id, changesetId, request.auth!.user.id);
    } catch (err) {
      if (!(err instanceof MergeConflicts)) throw err;
      return reply.status(409).send({ error: 'merge_conflict', message: err.message, conflicts: err.conflicts });
    }
    const cs = await loadChangeset(app.db, id, changesetId);
    const { id: userId, name, email } = request.auth!.user;
    const git = await finishInGit(app, s, cs, { id: userId, name, email });
    return { ...(await loadDto(app.db, id, changesetId)), git } satisfies MergeResultDto;
  });

  // Удаление ветки фичи в git. Черновик и main не меняются; следующая выгрузка фичи создаст ветку заново.
  app.delete('/spaces/:id/changesets/:changesetId/branch', async (request) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    const s = await requireSpace(request, id);
    const cs = await loadChangeset(app.db, id, changesetId);
    if (!cs.gitBranch) throw conflict('no_branch', 'This feature has no git branch');
    const repo = (await projectRepo(app, s)) ?? cannotSync(s);
    await deleteFeatureBranch(app.db, cs, repo);
    return loadDto(app.db, id, changesetId);
  });

  // Вместе с фичей удаляется её ветка в git (если так настроено). Сбой git удаление фичи не останавливает.
  app.delete('/spaces/:id/changesets/:changesetId', async (request, reply) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    const s = await requireSpace(request, id);
    const cs = await loadChangeset(app.db, id, changesetId);
    await deleteChangeset(app.db, id, changesetId);
    if (cs.gitBranch && s.deleteBranchOnDelete) {
      try {
        const repo = await projectRepo(app, s);
        if (repo) await repo.deleteBranch(cs.gitBranch);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
      }
    }
    return reply.status(204).send();
  });
};
