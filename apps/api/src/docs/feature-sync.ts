import { type FeatureSyncResultDto, slugify } from '@specforge/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { changeset, space } from '../db/schema.js';
import { conflict } from '../errors.js';
import { managedFile } from '../sync/files.js';
import type { CommitAction, DocsRepo } from '../sync/repo.js';
import { featureDiff } from './diff.js';
import type { ChangesetRow } from './feature.js';

type Author = { name: string; email: string };

// Выгрузка черновика в ветку <slug> (название фичи): один коммит с файлами, которые отличаются от ветки.
// Новая ветка начинается от вершины ветки проекта по умолчанию. Обратно из ветки в черновик пока не забирается.
export async function syncFeature(db: Db, cs: ChangesetRow, repo: DocsRepo, author: Author): Promise<FeatureSyncResultDto> {
  const [s] = await db.select({ defaultBranch: space.defaultBranch }).from(space).where(eq(space.id, cs.spaceId));
  const branch = cs.gitBranch ?? featureBranchName(cs, s!.defaultBranch);

  const head = await repo.branchHead(branch);
  const startFrom = head ? undefined : ((await repo.branchHead(s!.defaultBranch)) ?? undefined);
  const baseRef = head ?? startFrom;
  if (!baseRef) throw conflict('no_base_commit', `Branch ${s!.defaultBranch} has no commits yet: sync the project first`);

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
    if (!cs.gitBranch && head) await db.update(changeset).set({ gitBranch: branch }).where(eq(changeset.id, cs.id));
    return { branch, pushed: 0, commitSha: head, commitUrl: null };
  }
  const commit = await repo.commit({
    branch,
    message: `Feature: ${cs.title}`,
    actions,
    authorName: author.name,
    authorEmail: author.email,
    startFrom,
  });
  if (cs.gitBranch !== branch) await db.update(changeset).set({ gitBranch: branch }).where(eq(changeset.id, cs.id));
  return { branch, pushed: actions.length, commitSha: commit.id, commitUrl: commit.url };
}

// Имя ветки — slug названия фичи. Ветку проекта по умолчанию фича занять не может: тогда к имени добавляется id.
export function featureBranchName(cs: Pick<ChangesetRow, 'id' | 'title'>, defaultBranch: string) {
  const slug = slugify(cs.title);
  if (!slug) return cs.id.slice(0, 8);
  return slug === defaultBranch ? `${slug}-${cs.id.slice(0, 8)}` : slug;
}

// Ветка фичи больше не нужна: удаляется в git и забывается фичей.
export async function deleteFeatureBranch(db: Db, cs: ChangesetRow, repo: DocsRepo) {
  if (!cs.gitBranch) return null;
  await repo.deleteBranch(cs.gitBranch);
  await db.update(changeset).set({ gitBranch: null }).where(eq(changeset.id, cs.id));
  return cs.gitBranch;
}
