import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { changeset, space } from '../db/schema.js';
import type { DocScope } from '../docs/common.js';
import { deleteChangeset, featureScope, logEvent, snapshotMain } from '../docs/feature.js';
import { conflict, HttpError } from '../errors.js';
import { type FileNode, managedFile, parseFile } from './files.js';
import type { DocsRepo } from './repo.js';

type Author = { id: string };

// Ветки репозитория, у которых ещё нет фичи, становятся новыми фичами (concept/git.md, «Sync on project»).
// Название фичи — имя ветки, а черновик — файлы ветки, которые отличаются от main. Ветки, с которыми
// уже связана какая-то фича, не трогаются. Вызывать после syncMain: тогда ветка по умолчанию совпадает с main.
export async function syncBranches(db: Db, spaceId: string, repo: DocsRepo, author: Author) {
  const result = { created: [] as string[], failed: [] as string[] };
  const [s] = await db.select({ defaultBranch: space.defaultBranch }).from(space).where(eq(space.id, spaceId));
  const base = await repo.branchHead(s!.defaultBranch);
  if (!base) return result;

  const linked = new Set(
    (await db.select({ branch: changeset.gitBranch }).from(changeset).where(and(eq(changeset.spaceId, spaceId), isNotNull(changeset.gitBranch)))).map((r) => r.branch),
  );
  const fresh = (await repo.listBranches()).filter((b) => b !== s!.defaultBranch && !linked.has(b)).sort();
  for (const branch of fresh) {
    try {
      if (await importBranch(db, spaceId, repo, base, branch, author)) result.created.push(branch);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      result.failed.push(`${branch}: ${err.message}`);
    }
  }
  return result;
}

// false — фича с этой веткой уже появилась (параллельная синхронизация).
async function importBranch(db: Db, spaceId: string, repo: DocsRepo, base: string, branch: string, author: Author) {
  const head = await repo.branchHead(branch);
  if (!head) return false;

  const created = await db.transaction(async (tx) => {
    // Параллельные синхронизации одного проекта не создают две фичи на ветку.
    await tx.select({ id: space.id }).from(space).where(eq(space.id, spaceId)).for('update');
    const [taken] = await tx
      .select({ id: changeset.id })
      .from(changeset)
      .where(and(eq(changeset.spaceId, spaceId), eq(changeset.gitBranch, branch)))
      .limit(1);
    if (taken) return null;
    const baseSnapshotId = await snapshotMain(tx, spaceId, author.id);
    const [row] = await tx
      .insert(changeset)
      .values({ spaceId, title: branch.slice(0, 200), baseSnapshotId, gitBranch: branch, headGitSha: head, authorId: author.id })
      .returning();
    await logEvent(tx, { changesetId: row!.id, kind: 'created', actorId: author.id });
    return row!;
  });
  if (!created) return false;

  try {
    await fillDraft(repo, featureScope(db, created), base, head, author.id);
  } catch (err) {
    // Недоимпортированную фичу не оставляем: следующая синхронизация попробует ветку заново.
    await deleteChangeset(db, spaceId, created.id);
    throw err;
  }
  return true;
}

// Правки ветки относительно ветки по умолчанию → черновик фичи.
// Возвращает, сколько файлов затронуто.
export async function fillDraft(repo: DocsRepo, scope: DocScope, base: string, head: string, authorId: string) {
  const { diffs } = await repo.compare(base, head);
  const depth = (f: FileNode) => f.path.split('/').length;

  const removed: FileNode[] = [];
  const changed: { file: string; target: FileNode }[] = [];
  for (const d of diffs) {
    if (d.deleted_file || d.renamed_file) {
      const target = managedFile(d.old_path);
      if (target) removed.push(target);
    }
    const target = !d.deleted_file ? managedFile(d.new_path) : null;
    if (target) changed.push({ file: d.new_path, target });
  }

  // Папка без index.md, в которой лежат файлы ветки.
  const ensureFolder = async (path: string): Promise<string> => {
    const found = (await scope.tree()).find((n) => n.path === path);
    if (found) {
      if (found.kind !== 'folder') throw conflict('path_taken', `${path} is a document, but the branch needs a folder there`);
      return found.id;
    }
    const slash = path.lastIndexOf('/');
    const parentId = slash < 0 ? null : await ensureFolder(path.slice(0, slash));
    return scope.create({ parentId, kind: 'folder', slug: path.slice(slash + 1), body: '' }, authorId);
  };

  // Сначала папки и мелкие пути: так родитель всегда создаётся раньше потомков.
  changed.sort((a, b) => depth(a.target) - depth(b.target) || Number(b.target.kind === 'folder') - Number(a.target.kind === 'folder'));
  for (const { file, target } of changed) {
    const body = parseFile(await repo.readFile(file, head));
    const existing = (await scope.tree()).find((n) => n.path === target.path);
    if (existing) {
      if (existing.kind !== target.kind) throw conflict('path_taken', `${target.path} has a different type in the branch`);
      // Правка с тем же текстом — пустая операция.
      await scope.update(existing.id, { baseVersionId: existing.versionId, body }, authorId);
      continue;
    }
    const slash = target.path.lastIndexOf('/');
    const parentId = slash < 0 ? null : await ensureFolder(target.path.slice(0, slash));
    await scope.create({ parentId, kind: target.kind, slug: target.path.slice(slash + 1), body }, authorId);
  }

  // Удалённое в ветке: сначала самое глубокое. Узла уже может не быть — его унесла удаляемая папка.
  // Папку с удалённым index.md убираем, только если в ветке в ней больше ничего нет.
  const inBranch = removed.some((r) => r.kind === 'folder') ? (await repo.listFiles(head)).filter((f) => managedFile(f)) : [];
  for (const target of removed.sort((a, b) => depth(b) - depth(a))) {
    if (target.kind === 'folder' && inBranch.some((f) => f.startsWith(`${target.path}/`))) continue;
    const found = (await scope.tree()).find((n) => n.path === target.path);
    if (found) await scope.remove(found.id, authorId);
  }
  return changed.length + removed.length;
}
