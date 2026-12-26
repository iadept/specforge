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
import { type ChangesetRow, deleteChangeset, featureState, loadChangeset, logEvent, snapshotMain, withPaths } from '../docs/feature.js';
import { conflict, HttpError } from '../errors.js';
import { MergeConflicts, mainChangesSince, mergeChangeset, rebaseChangeset } from '../docs/merge.js';
import { projectSyncDone } from '../sync/background.js';
import { projectRepo } from './sync.js';
import { commitMessage, currentRows, syncMain } from '../sync/main.js';

const spaceParams = z.object({ id: z.string().uuid() });
const changesetParams = spaceParams.extend({ changesetId: z.string().uuid() });
const mergeBody = z.object({
  resolutions: z
    .record(z.string().uuid(), z.union([z.object({ use: z.enum(['main', 'feature']) }), z.object({ text: z.string() })]))
    .default({}),
});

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
  createdAt: r.changeset.createdAt.toISOString(),
  updatedAt: r.changeset.updatedAt.toISOString(),
});

async function loadDto(db: Db, spaceId: string, changesetId: string) {
  await loadChangeset(db, spaceId, changesetId);
  const [row] = await listQuery(db).where(eq(changeset.id, changesetId));
  return toDto(row!);
}

// Any user can manage a feature (status, owner, deletion).
async function requireFeature(request: FastifyRequest, spaceId: string, changesetId: string) {
  await requireSpace(request, spaceId);
  return loadChangeset(request.server.db, spaceId, changesetId);
}

// Done: main goes to the project branch. A git error is returned in the response, not thrown:
// the merge into main is already done by then. Used by both the Done button and MCP.
// null: the project has no repo; edits will reach git via project sync.
export async function finishInGit(app: FastifyInstance, s: SpaceRow, merged: ChangesetRow, author: Author): Promise<FeatureGitDoneDto | null> {
  const done: FeatureGitDoneDto = { sync: null, error: null };
  // A running project Sync pushes main too: let it end first, so both don't commit to the branch at once.
  await projectSyncDone(s.id);
  try {
    const repo = await projectRepo(app, s);
    if (!repo) return null;
    done.sync = await syncMain(app.db, s.id, repo, author, { message: commitMessage(s.featureDoneCommitMessage, merged.title) });
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    done.error = err.message;
  }
  return done;
}

export const changesetRoutes: FastifyPluginAsync = async (app) => {
  app.get('/spaces/:id/changesets', async (request) => {
    const { id } = spaceParams.parse(request.params);
    await requireSpace(request, id);
    const rows = await listQuery(app.db).where(eq(changeset.spaceId, id)).orderBy(desc(changeset.updatedAt));
    return rows.map(toDto);
  });

  // A new feature starts from the current main state: its snapshot becomes the draft base.
  app.post('/spaces/:id/changesets', async (request, reply) => {
    const { id } = spaceParams.parse(request.params);
    await requireSpace(request, id);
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
    return reply.status(201).send(await loadDto(app.db, id, changesetId));
  });

  app.get('/spaces/:id/changesets/:changesetId', async (request): Promise<ChangesetDetailDto> => {
    const { id, changesetId } = changesetParams.parse(request.params);
    await requireSpace(request, id);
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
    return { ...toDto(row!), changes: list, mainChanges };
  });

  app.get('/spaces/:id/changesets/:changesetId/diff', async (request): Promise<FileDiffDto[]> => {
    const { id, changesetId } = changesetParams.parse(request.params);
    await requireSpace(request, id);
    return featureDiff(app.db, await loadChangeset(app.db, id, changesetId));
  });

  // Feature history, newest events first.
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
    const body = updateChangesetBody.parse(request.body);
    const cs = await requireFeature(request, id, changesetId);
    if (cs.status === 'done') throw conflict('done', 'A done feature can’t be changed');
    // Status changes only in order Draft -> In progress; Done is set by merging into main.
    if (body.status && body.status !== cs.status && !(cs.status === 'draft' && body.status === 'in_progress')) {
      throw conflict('status_order', 'Status can only change in order: Draft, In progress, Done');
    }
    let ownerName: string | null = null;
    if (body.authorId) {
      // Any active user can be the feature owner.
      const [owner] = await app.db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(and(eq(user.id, body.authorId), eq(user.status, 'active')))
        .limit(1);
      if (!owner) throw new HttpError(400, 'invalid_owner', 'The owner must be an active user');
      ownerName = owner.name;
    }
    if (Object.values(body).some((v) => v !== undefined)) {
      const actorId = request.auth!.user.id;
      await app.db.transaction(async (tx) => {
        const now = new Date();
        await tx
          .update(changeset)
          .set({ ...body, updatedAt: now })
          .where(eq(changeset.id, changesetId));
        // Only what actually changed goes into history.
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

  // Update from main. On conflict the feature doesn't change; the body may resolve conflicts of some documents.
  app.post('/spaces/:id/changesets/:changesetId/rebase', async (request, reply) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    await requireSpace(request, id);
    const { resolutions } = mergeBody.parse(request.body ?? {});
    try {
      await rebaseChangeset(app.db, id, changesetId, request.auth!.user.id, resolutions);
    } catch (err) {
      if (!(err instanceof MergeConflicts)) throw err;
      return reply.status(409).send({ error: 'merge_conflict', message: err.message, conflicts: err.conflicts });
    }
    return loadDto(app.db, id, changesetId);
  });

  // Done is a merge into main: any user. If the project has a repo, main is exported right away to the project branch.
  app.post('/spaces/:id/changesets/:changesetId/merge', async (request, reply) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    const s = await requireSpace(request, id);
    const { resolutions } = mergeBody.parse(request.body ?? {});
    try {
      await mergeChangeset(app.db, id, changesetId, request.auth!.user.id, resolutions);
    } catch (err) {
      if (!(err instanceof MergeConflicts)) throw err;
      return reply.status(409).send({ error: 'merge_conflict', message: err.message, conflicts: err.conflicts });
    }
    const cs = await loadChangeset(app.db, id, changesetId);
    const { id: userId, name, email } = request.auth!.user;
    const git = await finishInGit(app, s, cs, { id: userId, name, email });
    return { ...(await loadDto(app.db, id, changesetId)), git } satisfies MergeResultDto;
  });

  app.delete('/spaces/:id/changesets/:changesetId', async (request, reply) => {
    const { id, changesetId } = changesetParams.parse(request.params);
    await requireSpace(request, id);
    await deleteChangeset(app.db, id, changesetId);
    return reply.status(204).send();
  });
};
