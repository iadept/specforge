import { type FeatureSyncResultDto, slugify } from '@specforge/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { changeset, space } from '../db/schema.js';
import { conflict, HttpError } from '../errors.js';
import { fillDraft } from '../sync/branches.js';
import { managedFile } from '../sync/files.js';
import type { CommitAction, DocsRepo } from '../sync/repo.js';
import { featureDiff } from './diff.js';
import { type ChangesetRow, featureScope } from './feature.js';

type Author = { id: string; name: string; email: string };

// Выгрузка черновика в ветку <slug> (название фичи): один коммит с файлами, которые отличаются от ветки.
// Новая ветка начинается от вершины ветки проекта по умолчанию. Обратно из ветки в черновик пока не забирается.
export async function syncFeature(db: Db, cs: ChangesetRow, repo: DocsRepo, author: Author): Promise<FeatureSyncResultDto> {
  const [s] = await db.select({ defaultBranch: space.defaultBranch, commitMessage: space.featureCommitMessage }).from(space).where(eq(space.id, cs.spaceId));
  const branch = cs.gitBranch ?? featureBranchName(cs, s!.defaultBranch);

  const head = await repo.branchHead(branch);
  const startFrom = head ? undefined : ((await repo.branchHead(s!.defaultBranch)) ?? undefined);
  const baseRef = head ?? startFrom;
  if (!baseRef) throw conflict('no_base_commit', `Branch ${s!.defaultBranch} has no commits yet: sync the project first`);

  // Коммиты, добавленные в ветку мимо Specforge, сначала попадают в черновик. Если один документ изменён и там, и там,
  // побеждает git; прежние версии документа остаются в его истории.
  let pulled = 0;
  if (head && cs.headGitSha && head !== cs.headGitSha) {
    try {
      pulled = await fillDraft(repo, featureScope(db, cs), cs.headGitSha, head, author.id);
    } catch (err) {
      // Прежнего коммита уже нет в git (ветку переписали): сравнить не с чем, выгрузка идёт как раньше.
      if (!(err instanceof HttpError)) throw err;
    }
  }

  const existing = new Set((await repo.listFiles(baseRef)).filter((f) => managedFile(f)));
  const actions: CommitAction[] = [];
  for (const d of await featureDiff(db, cs)) {
    if (d.oldFile && d.oldFile !== d.newFile && existing.has(d.oldFile)) actions.push({ action: 'delete', file_path: d.oldFile });
    if (!d.newFile) continue;
    if (!existing.has(d.newFile)) {
      actions.push({ action: 'create', file_path: d.newFile, content: d.newText });
    } else if ((await repo.readFile(d.newFile, baseRef)) !== d.newText) {
      actions.push({ action: 'update', file_path: d.newFile, content: d.newText });
    }
  }

  if (!actions.length) {
    if (head) await db.update(changeset).set({ gitBranch: branch, headGitSha: head, gitSyncedAt: new Date() }).where(eq(changeset.id, cs.id));
    return { branch, pushed: 0, pulled, commitSha: head, commitUrl: null };
  }
  const commit = await repo.commit({
    branch,
    message: commitMessage(s!.commitMessage, cs.title),
    actions,
    authorName: author.name,
    authorEmail: author.email,
    startFrom,
  });
  await db.update(changeset).set({ gitBranch: branch, headGitSha: commit.id, gitSyncedAt: new Date() }).where(eq(changeset.id, cs.id));
  return { branch, pushed: actions.length, pulled, commitSha: commit.id, commitUrl: commit.url };
}

// Сообщение коммита из настроек проекта: $name — название фичи.
export const commitMessage = (template: string, title: string) => template.replaceAll('$name', () => title);

// Имя ветки — slug названия фичи. Ветку проекта по умолчанию фича занять не может: тогда к имени добавляется id.
export function featureBranchName(cs: Pick<ChangesetRow, 'id' | 'title'>, defaultBranch: string) {
  const slug = slugify(cs.title);
  if (!slug) return cs.id.slice(0, 8);
  return slug === defaultBranch ? `${slug}-${cs.id.slice(0, 8)}` : slug;
}

// Ветка новой фичи: от вершины ветки проекта по умолчанию, без коммитов. Нет коммитов в основной ветке — ветки нет,
// её создаст первая выгрузка.
export async function createFeatureBranch(db: Db, cs: ChangesetRow, repo: DocsRepo) {
  const [s] = await db.select({ defaultBranch: space.defaultBranch }).from(space).where(eq(space.id, cs.spaceId));
  const from = await repo.branchHead(s!.defaultBranch);
  if (!from) return null;
  const branch = featureBranchName(cs, s!.defaultBranch);
  await repo.createBranch(branch, from);
  await db.update(changeset).set({ gitBranch: branch, headGitSha: from, gitSyncedAt: new Date() }).where(eq(changeset.id, cs.id));
  return branch;
}

// Фича переименована: ветка получает имя по новому названию (новая ветка на том же коммите, старая удаляется).
// Нет ветки, имя не изменилось или новое имя уже занято в git — ничего не делает. Возвращает новое имя ветки.
export async function renameFeatureBranch(db: Db, cs: ChangesetRow, title: string, repo: DocsRepo) {
  if (!cs.gitBranch) return null;
  const [s] = await db.select({ defaultBranch: space.defaultBranch }).from(space).where(eq(space.id, cs.spaceId));
  const branch = featureBranchName({ id: cs.id, title }, s!.defaultBranch);
  if (branch === cs.gitBranch) return null;
  const head = await repo.branchHead(cs.gitBranch);
  // Ветку удалили в git: следующая выгрузка создаст её под новым именем.
  if (head) {
    // Имя занято другой веткой: фича остаётся на прежней.
    if (await repo.branchHead(branch)) return null;
    await repo.createBranch(branch, head);
    await repo.deleteBranch(cs.gitBranch);
  }
  await db.update(changeset).set({ gitBranch: head ? branch : null }).where(eq(changeset.id, cs.id));
  return branch;
}

// Ветка фичи больше не нужна: удаляется в git и забывается фичей.
export async function deleteFeatureBranch(db: Db, cs: ChangesetRow, repo: DocsRepo) {
  if (!cs.gitBranch) return null;
  await repo.deleteBranch(cs.gitBranch);
  await db.update(changeset).set({ gitBranch: null }).where(eq(changeset.id, cs.id));
  return cs.gitBranch;
}
