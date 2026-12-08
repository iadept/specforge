import { nodeFile, type SyncResultDto, type SyncStatusDto, type TreeNodeDto } from '@specforge/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { blob, node, nodeCurrent, nodeVersion, snapshot, snapshotEntry, space, syncState } from '../db/schema.js';
import { childPath, parentPathOf, putBlob, sortKeyAfter, type Tx, versionColumns } from '../docs/common.js';
import { snapshotRows, withPaths } from '../docs/feature.js';
import { searchVector } from '../docs/main.js';
import { isProjectSyncing, lastProjectSync } from './background.js';
import { managedFile, parseFile, renderFile } from './files.js';
import type { CommitAction, DocsRepo } from './repo.js';

type SpaceRow = typeof space.$inferSelect;
type Version = { body: string; meta: Record<string, unknown> };

const READ_CONCURRENCY = 8;
// Temporary path while moving nodes, to avoid the unique index (space_id, path); ":" never occurs in a slug.
const tmpPath = (id: string) => `:sync/${id}`;

export async function currentRows(db: Db | Tx, spaceId: string): Promise<TreeNodeDto[]> {
  return db
    .select({ ...versionColumns, path: nodeCurrent.path })
    .from(nodeCurrent)
    .innerJoin(nodeVersion, eq(nodeVersion.id, nodeCurrent.nodeVersionId))
    .innerJoin(node, eq(node.id, nodeCurrent.nodeId))
    .where(eq(nodeCurrent.spaceId, spaceId));
}

async function syncedSnapshot(db: Db | Tx, spaceId: string, branch: string) {
  const [state] = await db
    .select()
    .from(syncState)
    .where(and(eq(syncState.spaceId, spaceId), eq(syncState.branch, branch)))
    .limit(1);
  if (!state?.lastSyncedSha) return null;
  const [found] = await db
    .select({ id: snapshot.id, createdAt: snapshot.createdAt })
    .from(snapshot)
    .where(and(eq(snapshot.spaceId, spaceId), eq(snapshot.gitSha, state.lastSyncedSha)))
    .orderBy(desc(snapshot.createdAt))
    .limit(1);
  return found ? { ...found, sha: state.lastSyncedSha } : null;
}

async function loadVersions(db: Db | Tx, versionIds: string[]) {
  const versions = new Map<string, Version>();
  if (!versionIds.length) return versions;
  const rows = await db
    .select({ id: nodeVersion.id, body: blob.body, meta: nodeVersion.meta })
    .from(nodeVersion)
    .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
    .where(inArray(nodeVersion.id, versionIds));
  for (const r of rows) versions.set(r.id, { body: r.body ?? '', meta: (r.meta ?? {}) as Record<string, unknown> });
  return versions;
}

// Nodes by their versions (without paths).
async function versionRows(db: Db | Tx, versionIds: string[]) {
  if (!versionIds.length) return [];
  return db.select(versionColumns).from(nodeVersion).innerJoin(node, eq(node.id, nodeVersion.nodeId)).where(inArray(nodeVersion.id, versionIds));
}

// Nodes whose main working state differs from the exported one: created, deleted or changed since sync.
function localChanges(current: TreeNodeDto[], synced: TreeNodeDto[]) {
  const syncedVersion = new Map(synced.map((r) => [r.id, r.versionId]));
  const currentVersion = new Map(current.map((r) => [r.id, r.versionId]));
  const changed = new Set<string>();
  for (const id of new Set([...syncedVersion.keys(), ...currentVersion.keys()])) {
    if (syncedVersion.get(id) !== currentVersion.get(id)) changed.add(id);
  }
  return changed;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Whether the project settings specify a repo for the selected hosting.
export const repoConfigured = (s: SpaceRow) =>
  s.gitProvider === 'gitlab' ? Boolean(s.gitlabProjectId) : s.gitProvider === 'github' ? Boolean(s.githubRepo) : Boolean(s.localRepoPath);

export async function syncStatus(db: Db, s: SpaceRow, repo: DocsRepo | null): Promise<SyncStatusDto> {
  const synced = await syncedSnapshot(db, s.id, s.defaultBranch);
  const current = await currentRows(db, s.id);
  const syncedRows = synced ? await snapshotRows(db, synced.id) : [];
  const status: SyncStatusDto = {
    branch: s.defaultBranch,
    provider: s.gitProvider,
    configured: repoConfigured(s),
    connected: repo !== null,
    lastSyncedSha: synced?.sha ?? null,
    lastSyncedAt: synced?.createdAt.toISOString() ?? null,
    pendingChanges: localChanges(current, withPaths(syncedRows)).size,
    incomingCommits: null,
    incomingError: null,
    syncing: isProjectSyncing(s.id),
    ...lastProjectSync(s.id),
  };
  if (repo) {
    try {
      const head = await repo.branchHead(s.defaultBranch);
      if (!head) status.incomingCommits = 0;
      else if (synced) status.incomingCommits = head === synced.sha ? 0 : (await repo.compare(synced.sha, head)).commits;
    } catch (err) {
      status.incomingError = err instanceof Error ? err.message : String(err);
    }
  }
  return status;
}

type Author = { id: string; name: string; email: string };

// Step 1: new branch commits -> main. A node edited in main since the last sync is not overwritten
// (DB wins). Step 2: everything main differs from the branch by goes as one commit to the branch, authored by the user who clicked.
// message: commit title from project settings (sync or done message); the file list goes below it.
export async function syncMain(db: Db, spaceId: string, repo: DocsRepo, author: Author, opts: { message?: string } = {}): Promise<SyncResultDto> {
  return db.transaction(async (tx) => {
    // One sync per project at a time; main edits in the UI wait until it finishes.
    const [s] = await tx.select().from(space).where(eq(space.id, spaceId)).for('update');
    await tx.select({ id: nodeCurrent.nodeId }).from(nodeCurrent).where(eq(nodeCurrent.spaceId, spaceId)).for('update');
    const branch = s!.defaultBranch;

    const synced = await syncedSnapshot(tx, spaceId, branch);
    const syncedTree = withPaths(synced ? await snapshotRows(tx, synced.id) : []);
    const head = await repo.branchHead(branch);

    const result: SyncResultDto = { commitSha: head, commitUrl: null, pushed: 0, imported: [], deleted: [], conflicts: [], skipped: [], newFeatures: [], failedBranches: [] };

    // What changed in git: since the last sync, or the whole branch tree if there was none.
    const remotePaths = new Set(head ? (await repo.listFiles(head)).filter((f) => managedFile(f)) : []);
    const remote = new Map<string, string>();
    const changedInGit: string[] = [];
    const deletedInGit: string[] = [];
    if (head && synced && head !== synced.sha) {
      const { diffs } = await repo.compare(synced.sha, head);
      for (const d of diffs) {
        if ((d.deleted_file || d.renamed_file) && managedFile(d.old_path)) deletedInGit.push(d.old_path);
        if (!d.deleted_file && managedFile(d.new_path)) changedInGit.push(d.new_path);
      }
    } else if (head && !synced) {
      changedInGit.push(...remotePaths);
    }
    const contents = await mapLimit(changedInGit, READ_CONCURRENCY, (f) => repo.readFile(f, head!));
    changedInGit.forEach((f, i) => remote.set(f, contents[i]!));

    // --- Import ---
    const current = await currentRows(tx, spaceId);
    const changedLocally = localChanges(current, syncedTree);
    const work = new Map(current.map((r) => [r.id, { ...r }]));
    const dbPath = new Map(current.map((r) => [r.id, r.path]));
    const byPath = new Map(current.map((r) => [r.path, r.id]));
    const versions = await loadVersions(tx, current.map((r) => r.versionId));
    const importedIds = new Set<string>();
    // Node versions in git at head: contents of the new snapshot.
    const inGit = new Map(syncedTree.map((r) => [r.id, r.versionId]));

    const nextSortKey = (parentId: string | null) =>
      sortKeyAfter([...work.values()].filter((r) => r.parentId === parentId).reduce<string | null>((m, r) => (m && m > r.sortKey ? m : r.sortKey), null));

    type Values = { parentId: string | null; slug: string; sortKey: string; body: string; meta: Record<string, unknown> };
    const insertVersion = async (id: string, v: Values) => {
      const [version] = await tx
        .insert(nodeVersion)
        .values({ nodeId: id, parentId: v.parentId, slug: v.slug, sortKey: v.sortKey, blobSha: await putBlob(tx, v.body), meta: v.meta })
        .returning({ id: nodeVersion.id });
      inGit.set(id, version!.id);
      return version!;
    };
    const writeVersion = async (id: string, kind: 'folder' | 'doc', v: Values) => {
      const version = await insertVersion(id, v);
      const values = { nodeVersionId: version!.id, search: searchVector(v.slug, v.body), path: tmpPath(id) };
      if (work.has(id)) await tx.update(nodeCurrent).set(values).where(eq(nodeCurrent.nodeId, id));
      else await tx.insert(nodeCurrent).values({ nodeId: id, spaceId, ...values });
      const old = work.get(id);
      if (old && byPath.get(old.path) === id) byPath.delete(old.path);
      const path = childPath(v.parentId ? work.get(v.parentId)!.path : null, v.slug);
      work.set(id, { id, kind, parentId: v.parentId, slug: v.slug, sortKey: v.sortKey, versionId: version!.id, path });
      dbPath.set(id, tmpPath(id));
      byPath.set(path, id);
      versions.set(version!.id, { body: v.body, meta: v.meta });
      importedIds.add(id);
    };

    // Folder missing from the DB that has files in git but no index.md.
    const ensureFolder = async (path: string): Promise<string | null> => {
      const existing = byPath.get(path);
      if (existing) return work.get(existing)!.kind === 'folder' ? existing : null;
      const parentPath = parentPathOf(path);
      const parentId = parentPath ? await ensureFolder(parentPath) : null;
      if (parentPath && !parentId) return null;
      const slug = path.slice(path.lastIndexOf('/') + 1);
      const [created] = await tx.insert(node).values({ spaceId, kind: 'folder' }).returning({ id: node.id });
      await writeVersion(created!.id, 'folder', { parentId, slug, sortKey: nextSortKey(parentId), body: '', meta: {} });
      return created!.id;
    };

    const depth = (f: string) => managedFile(f)!.path.split('/').length;
    const ordered = [...changedInGit].sort((a, b) => depth(a) - depth(b) || Number(b.endsWith('/index.md')) - Number(a.endsWith('/index.md')));
    for (const file of ordered) {
      const target = managedFile(file)!;
      const body = parseFile(remote.get(file)!);

      // A node is identified by its file path; moving a file in git means deleting the old node and creating a new one.
      let id: string | null = null;
      const atPath = byPath.get(target.path);
      if (atPath && work.get(atPath)!.kind === target.kind && !importedIds.has(atPath)) id = atPath;

      const parentPath = parentPathOf(target.path);
      const parentId = parentPath ? await ensureFolder(parentPath) : null;
      const owner = byPath.get(target.path);
      if ((parentPath && !parentId) || (owner && owner !== id)) {
        result.skipped.push(file);
        continue;
      }
      if (!id) {
        const [created] = await tx.insert(node).values({ spaceId, kind: target.kind }).returning({ id: node.id });
        id = created!.id;
      }

      const existing = work.get(id);
      const conflict = changedLocally.has(id);
      const slug = target.path.slice(target.path.lastIndexOf('/') + 1);
      // Order isn't stored in git: a known node keeps its order, a new one goes to the end.
      const next = {
        parentId,
        slug,
        sortKey: existing?.sortKey ?? nextSortKey(parentId),
        body,
        meta: existing ? versions.get(existing.versionId)!.meta : {},
      };
      if (conflict) {
        await insertVersion(id, next);
        importedIds.add(id);
        result.conflicts.push(file);
        continue;
      }
      if (existing) {
        const v = versions.get(existing.versionId)!;
        if (existing.parentId === next.parentId && existing.slug === next.slug && v.body.replace(/\n+$/, '') === next.body) {
          importedIds.add(id);
          inGit.set(id, existing.versionId);
          continue;
        }
      }
      await writeVersion(id, target.kind, next);
      result.imported.push(file);
    }

    // Remove from main what was deleted in git, unless edited since the sync; folders only if empty.
    const syncedOwner = new Map(syncedTree.map((r) => [nodeFile(r), r.id]));
    for (const file of [...deletedInGit].sort((a, b) => depth(b) - depth(a))) {
      const id = syncedOwner.get(file);
      if (!id || importedIds.has(id)) continue;
      inGit.delete(id);
      if (!work.has(id)) continue;
      if (changedLocally.has(id) || [...work.values()].some((r) => r.parentId === id)) {
        result.conflicts.push(file);
        continue;
      }
      await tx.delete(nodeCurrent).where(eq(nodeCurrent.nodeId, id));
      byPath.delete(work.get(id)!.path);
      work.delete(id);
      result.deleted.push(file);
    }

    // Paths are recomputed from ancestors' slugs: the import may have moved a folder with its children.
    const tree = withPaths(work.values());
    const moved = tree.filter((r) => dbPath.get(r.id) !== r.path);
    for (const r of moved) await tx.update(nodeCurrent).set({ path: tmpPath(r.id) }).where(eq(nodeCurrent.nodeId, r.id));
    for (const r of moved) await tx.update(nodeCurrent).set({ path: r.path }).where(eq(nodeCurrent.nodeId, r.id));

    // --- Export ---
    // Node files in the branch at head: from git versions, paths from ancestors' slugs.
    const gitTree = withPaths(await versionRows(tx, [...inGit.values()]));
    const missing = [...inGit.values()].filter((v) => !versions.has(v));
    for (const [id, v] of await loadVersions(tx, missing)) versions.set(id, v);
    const gitFile = new Map(gitTree.map((r) => [r.id, nodeFile(r)]));
    const desired = new Map<string, { content: string; node: TreeNodeDto }>();
    for (const r of tree) {
      const v = versions.get(r.versionId)!;
      desired.set(nodeFile(r), { content: renderFile(v.body), node: r });
    }
    const actions: CommitAction[] = [];
    const movedFrom = new Set<string>();
    for (const [file, { content, node: r }] of desired) {
      const was = gitFile.get(r.id);
      const known = remote.get(file);
      if (was === file && remotePaths.has(file)) {
        // Same file: write it if the text in git differs. Changing only the order doesn't change the file.
        const gitVersion = inGit.get(r.id);
        const gitBody = known !== undefined ? renderFile(parseFile(known)) : gitVersion ? renderFile(versions.get(gitVersion)!.body) : undefined;
        if (gitBody !== content) {
          actions.push({ action: 'update', file_path: file, content });
        }
      } else if (was && remotePaths.has(was) && !desired.has(was) && !movedFrom.has(was)) {
        movedFrom.add(was);
        actions.push({ action: 'move', previous_path: was, file_path: file, content });
      } else {
        actions.push({ action: remotePaths.has(file) ? 'update' : 'create', file_path: file, content });
      }
    }
    // Delete only files of nodes no longer in main; leave other files in the branch alone.
    for (const [id, file] of gitFile) {
      if (!work.has(id) && remotePaths.has(file) && !desired.has(file) && !movedFrom.has(file)) {
        actions.push({ action: 'delete', file_path: file });
      }
    }
    const order = { delete: 0, move: 1, update: 2, create: 3 } as const;
    actions.sort((a, b) => order[a.action] - order[b.action] || a.file_path.localeCompare(b.file_path));

    let sha = head;
    if (actions.length) {
      const listed = actions.slice(0, 20).map((a) => `${a.action} ${a.file_path}`);
      if (actions.length > listed.length) listed.push(`… and ${actions.length - listed.length} more`);
      const commit = await repo.commit({
        branch,
        message: `${opts.message ?? 'sync from Specforge'}\n\n${listed.join('\n')}`,
        actions,
        authorName: author.name,
        authorEmail: author.email,
      });
      sha = commit.id;
      result.commitSha = commit.id;
      result.commitUrl = commit.url;
      result.pushed = actions.length;
      // After the commit the branch matches main.
      inGit.clear();
      for (const r of tree) inGit.set(r.id, r.versionId);
    }
    // Nothing to commit means the branch files already match main (the difference could only be in order,
    // which git doesn't have): the snapshot takes main's versions, otherwise they'd stay counted as unexported.
    let changed = actions.length > 0 || result.imported.length > 0 || result.deleted.length > 0 || result.conflicts.length > 0;
    if (!actions.length && (tree.length !== inGit.size || tree.some((r) => inGit.get(r.id) !== r.versionId))) {
      inGit.clear();
      for (const r of tree) inGit.set(r.id, r.versionId);
      changed = true;
    }
    if (!sha || (sha === synced?.sha && !changed)) return result;

    // New snapshot = exactly what is in the branch at sha.
    const [parent] = await tx.select({ id: snapshot.id }).from(snapshot).where(eq(snapshot.spaceId, spaceId)).orderBy(desc(snapshot.createdAt)).limit(1);
    const [created] = await tx
      .insert(snapshot)
      .values({ spaceId, parentSnapshotId: parent?.id ?? null, gitSha: sha, authorId: author.id })
      .returning({ id: snapshot.id });
    if (inGit.size) {
      await tx.insert(snapshotEntry).values([...inGit].map(([nodeId, nodeVersionId]) => ({ snapshotId: created!.id, nodeId, nodeVersionId })));
    }
    await tx
      .insert(syncState)
      .values({ spaceId, branch, lastSyncedSha: sha })
      .onConflictDoUpdate({ target: [syncState.spaceId, syncState.branch], set: { lastSyncedSha: sha } });
    return result;
  });
}
