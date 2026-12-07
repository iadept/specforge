import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { changeset, space } from '../db/schema.js';
import type { DocScope } from '../docs/common.js';
import { deleteChangeset, featureScope, logEvent, snapshotMain } from '../docs/feature.js';
import { conflict, HttpError } from '../errors.js';
import { type FileNode, managedFile, parseFile } from './files.js';
import type { DocsRepo } from './repo.js';

type Author = { id: string };

// Repo branches that have no feature yet become new features (concept/git.md, "Sync on project").
// Feature name is the branch name; the draft is the branch files that differ from main. Branches already
// linked to a feature are left alone. Call after syncMain: then the default branch matches main.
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

// false: a feature with this branch already exists (concurrent sync).
async function importBranch(db: Db, spaceId: string, repo: DocsRepo, base: string, branch: string, author: Author) {
  const head = await repo.branchHead(branch);
  if (!head) return false;

  const created = await db.transaction(async (tx) => {
    // Concurrent syncs of one project do not create two features per branch.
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
    // Don't keep a half-imported feature: the next sync will retry the branch.
    await deleteChangeset(db, spaceId, created.id);
    throw err;
  }
  return true;
}

// Branch changes relative to the default branch -> feature draft.
// Returns how many files were touched.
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

  // Folder without index.md that contains branch files.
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

  // Folders and shorter paths first: a parent is always created before its children.
  changed.sort((a, b) => depth(a.target) - depth(b.target) || Number(b.target.kind === 'folder') - Number(a.target.kind === 'folder'));
  for (const { file, target } of changed) {
    const body = parseFile(await repo.readFile(file, head));
    const existing = (await scope.tree()).find((n) => n.path === target.path);
    if (existing) {
      if (existing.kind !== target.kind) throw conflict('path_taken', `${target.path} has a different type in the branch`);
      // An edit with the same text is a no-op.
      await scope.update(existing.id, { baseVersionId: existing.versionId, body }, authorId);
      continue;
    }
    const slash = target.path.lastIndexOf('/');
    const parentId = slash < 0 ? null : await ensureFolder(target.path.slice(0, slash));
    await scope.create({ parentId, kind: target.kind, slug: target.path.slice(slash + 1), body }, authorId);
  }

  // Deleted in the branch: deepest first. The node may already be gone, removed with a deleted folder.
  // A folder whose index.md was deleted is removed only if nothing else is left in it in the branch.
  const inBranch = removed.some((r) => r.kind === 'folder') ? (await repo.listFiles(head)).filter((f) => managedFile(f)) : [];
  for (const target of removed.sort((a, b) => depth(b) - depth(a))) {
    if (target.kind === 'folder' && inBranch.some((f) => f.startsWith(`${target.path}/`))) continue;
    const found = (await scope.tree()).find((n) => n.path === target.path);
    if (found) await scope.remove(found.id, authorId);
  }
  return changed.length + removed.length;
}
