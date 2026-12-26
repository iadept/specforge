import { CLOSED_CHANGESET_STATUSES, type FeatureEventKind, type TreeNodeDto, trimBody } from '@specforge/shared';
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { blob, changeset, changesetChange, changesetEvent, node, nodeCurrent, nodeVersion, snapshot, snapshotEntry } from '../db/schema.js';
import { conflict, HttpError, notFound } from '../errors.js';
import {
  assertMoveTarget,
  childPath,
  type DocScope,
  pickSlug,
  putBlob,
  SEARCH_LIMIT,
  searchQuery,
  searchSnippet,
  slugTakenError,
  type Tx,
  versionBody,
  versionColumns,
} from './common.js';

export type ChangesetRow = typeof changeset.$inferSelect;

type EventData = { path?: string; from?: string | null; to?: string | null; count?: number };

// Feature history entry, in the same transaction as the action itself.
export async function logEvent(
  tx: Db | Tx,
  e: { changesetId: string; kind: FeatureEventKind; actorId: string | null; nodeId?: string; versionId?: string; data?: EventData },
) {
  await tx.insert(changesetEvent).values({
    changesetId: e.changesetId,
    kind: e.kind,
    actorId: e.actorId,
    nodeId: e.nodeId ?? null,
    versionId: e.versionId ?? null,
    data: e.data ?? {},
  });
}
type NodeRow = Omit<TreeNodeDto, 'path'>;

export async function loadChangeset(db: Db | Tx, spaceId: string, changesetId: string, lock = false) {
  const query = db
    .select()
    .from(changeset)
    .where(and(eq(changeset.id, changesetId), eq(changeset.spaceId, spaceId)))
    .limit(1);
  const [found] = await (lock ? query.for('update') : query);
  if (!found) throw notFound('Draft not found');
  return found;
}

export function assertOpen(cs: ChangesetRow) {
  if (CLOSED_CHANGESET_STATUSES.includes(cs.status)) {
    throw conflict('changeset_closed', 'This draft is closed and can\'t be edited');
  }
}

// Snapshot of main's working state the feature starts from. It has no commit yet (git_sha = null).
// Deleting a draft: its edits, versions created in it, and nodes that don't exist outside the draft.
// main and the base snapshot don't change. A feature in Done is already merged into main: its versions stay in document history,
// only the link to the feature is removed from them.
export async function deleteChangeset(db: Db, spaceId: string, changesetId: string) {
  await db.transaction(async (tx) => {
    const cs = await loadChangeset(tx, spaceId, changesetId, true);
    if (cs.status === 'done') {
      await tx.update(nodeVersion).set({ changesetId: null }).where(eq(nodeVersion.changesetId, cs.id));
      await tx.delete(changeset).where(eq(changeset.id, cs.id));
      return;
    }
    const created = await tx
      .select({ nodeId: changesetChange.nodeId })
      .from(changesetChange)
      .where(and(eq(changesetChange.changesetId, cs.id), eq(changesetChange.op, 'create')));
    // First links to draft versions, then the versions themselves: foreign keys without cascade.
    await tx.delete(changesetChange).where(eq(changesetChange.changesetId, cs.id));
    await tx.delete(nodeVersion).where(eq(nodeVersion.changesetId, cs.id));
    if (created.length) {
      await tx.delete(node).where(inArray(node.id, created.map((c) => c.nodeId)));
    }
    await tx.delete(changeset).where(eq(changeset.id, cs.id));
  });
}

export async function snapshotMain(tx: Tx, spaceId: string, authorId: string) {
  const [parent] = await tx
    .select({ id: snapshot.id })
    .from(snapshot)
    .where(eq(snapshot.spaceId, spaceId))
    .orderBy(desc(snapshot.createdAt))
    .limit(1);
  const [created] = await tx
    .insert(snapshot)
    .values({ spaceId, parentSnapshotId: parent?.id ?? null, authorId })
    .returning({ id: snapshot.id });
  await tx.insert(snapshotEntry).select(
    tx
      .select({
        snapshotId: sql<string>`${created!.id}::uuid`.as('snapshot_id'),
        nodeId: nodeCurrent.nodeId,
        nodeVersionId: nodeCurrent.nodeVersionId,
      })
      .from(nodeCurrent)
      .where(eq(nodeCurrent.spaceId, spaceId)),
  );
  return created!.id;
}

// Paths from ancestor slugs; nodes whose parent is gone from the tree aren't shown.
export function withPaths(rows: Iterable<NodeRow>): TreeNodeDto[] {
  const byId = new Map<string, NodeRow>();
  for (const r of rows) byId.set(r.id, r);
  const paths = new Map<string, string | null>();
  const pathOf = (id: string, seen = new Set<string>()): string | null => {
    if (paths.has(id)) return paths.get(id)!;
    const n = byId.get(id);
    let path: string | null = null;
    if (n && !seen.has(id)) {
      seen.add(id);
      const parentPath = n.parentId ? pathOf(n.parentId, seen) : '';
      if (parentPath !== null) path = parentPath ? `${parentPath}/${n.slug}` : n.slug;
    }
    paths.set(id, path);
    return path;
  };
  const tree: TreeNodeDto[] = [];
  for (const n of byId.values()) {
    const path = pathOf(n.id);
    if (path !== null) tree.push({ ...n, path });
  }
  // Siblings by name only.
  return tree.sort((a, b) => cmp(a.slug, b.slug));
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Snapshot nodes (without paths).
export async function snapshotRows(db: Db | Tx, snapshotId: string | null): Promise<NodeRow[]> {
  if (!snapshotId) return [];
  return db
    .select(versionColumns)
    .from(snapshotEntry)
    .innerJoin(nodeVersion, eq(nodeVersion.id, snapshotEntry.nodeVersionId))
    .innerJoin(node, eq(node.id, snapshotEntry.nodeId))
    .where(eq(snapshotEntry.snapshotId, snapshotId));
}

async function changeRows(db: Db | Tx, changesetId: string) {
  return db
    .select({
      nodeId: changesetChange.nodeId,
      op: changesetChange.op,
      baseVersionId: changesetChange.baseVersionId,
      newVersionId: changesetChange.newVersionId,
      kind: node.kind,
      parentId: nodeVersion.parentId,
      slug: nodeVersion.slug,
    })
    .from(changesetChange)
    .innerJoin(node, eq(node.id, changesetChange.nodeId))
    .leftJoin(nodeVersion, eq(nodeVersion.id, changesetChange.newVersionId))
    .where(eq(changesetChange.changesetId, changesetId));
}

// Feature tree = base snapshot + its edits on top.
export async function featureState(db: Db | Tx, cs: ChangesetRow) {
  const base = await snapshotRows(db, cs.baseSnapshotId);
  const changes = await changeRows(db, cs.id);
  const rows = new Map(base.map((r) => [r.id, r]));
  for (const c of changes) {
    if (c.op === 'delete' || !c.newVersionId) rows.delete(c.nodeId);
    else rows.set(c.nodeId, { id: c.nodeId, kind: c.kind, parentId: c.parentId, slug: c.slug!, versionId: c.newVersionId });
  }
  return { base, changes, tree: withPaths(rows.values()) };
}

export function featureScope(db: Db, cs: ChangesetRow): DocScope {
  // Edits to one feature run one at a time: the draft row is locked for the transaction.
  const edit = <T>(run: (tx: Tx, state: Awaited<ReturnType<typeof featureState>>) => Promise<T>) =>
    db.transaction(async (tx) => {
      assertOpen(await loadChangeset(tx, cs.spaceId, cs.id, true));
      const result = await run(tx, await featureState(tx, cs));
      await tx.update(changeset).set({ updatedAt: sql`now()` }).where(eq(changeset.id, cs.id));
      return result;
    });

  const find = (tree: TreeNodeDto[], nodeId: string) => {
    const found = tree.find((n) => n.id === nodeId);
    if (!found) throw notFound('Document not found');
    return found;
  };
  const siblingSlugs = (tree: TreeNodeDto[], parentId: string | null, exceptId?: string) =>
    new Set(tree.filter((n) => n.parentId === parentId && n.id !== exceptId).map((n) => n.slug));

  return {
    tree: async () => (await featureState(db, cs)).tree,

    node: async (nodeId) => find((await featureState(db, cs)).tree, nodeId),

    create: (input, authorId) =>
      edit(async (tx, { tree }) => {
        if (input.parentId) {
          const parent = find(tree, input.parentId);
          if (parent.kind !== 'folder') throw new HttpError(400, 'parent_not_folder', 'Items can only be nested in a folder');
        }
        const taken = siblingSlugs(tree, input.parentId);
        const slug = await pickSlug(input, (s) => taken.has(s));

        const [created] = await tx.insert(node).values({ spaceId: cs.spaceId, kind: input.kind }).returning({ id: node.id });
        const [version] = await tx
          .insert(nodeVersion)
          .values({
            nodeId: created!.id,
            parentId: input.parentId,
            slug,
            blobSha: await putBlob(tx, trimBody(input.body)),
            authorId,
            changesetId: cs.id,
          })
          .returning({ id: nodeVersion.id });
        await tx.insert(changesetChange).values({ changesetId: cs.id, nodeId: created!.id, op: 'create', newVersionId: version!.id });
        const parentPath = input.parentId ? find(tree, input.parentId).path : null;
        await logEvent(tx, {
          changesetId: cs.id,
          kind: 'doc_created',
          actorId: authorId,
          nodeId: created!.id,
          versionId: version!.id,
          data: { path: childPath(parentPath, slug) },
        });
        return created!.id;
      }),

    // A node's first edit copies it into the feature (copy-on-write); later ones just repoint new_version_id.
    update: (nodeId, input, authorId) =>
      edit(async (tx, { tree }) => {
        const current = find(tree, nodeId);
        if (current.versionId !== input.baseVersionId) {
          throw conflict('version_conflict', 'The document was changed by someone else. Reload the page and try again.');
        }
        const previous = await versionBody(tx, current.versionId);
        const slug = input.slug ?? current.slug;
        const parentId = input.parentId === undefined ? current.parentId : input.parentId;
        const text = input.body === undefined ? previous.body : trimBody(input.body);
        const moved = parentId !== current.parentId;
        if (slug === current.slug && !moved && text === previous.body) return;
        const target = parentId ? find(tree, parentId) : null;
        if (moved) assertMoveTarget(current, target);
        if ((slug !== current.slug || moved) && siblingSlugs(tree, parentId, nodeId).has(slug)) throw slugTakenError();
        // Descendant paths are derived from parents automatically.

        const [version] = await tx
          .insert(nodeVersion)
          .values({
            nodeId,
            parentId,
            slug,
            blobSha: await putBlob(tx, text),
            meta: previous.meta,
            authorId,
            changesetId: cs.id,
          })
          .returning({ id: nodeVersion.id });
        await tx
          .insert(changesetChange)
          .values({ changesetId: cs.id, nodeId, op: 'update', baseVersionId: current.versionId, newVersionId: version!.id })
          .onConflictDoUpdate({ target: [changesetChange.changesetId, changesetChange.nodeId], set: { newVersionId: version!.id } });
        await logEvent(tx, {
          changesetId: cs.id,
          kind: 'doc_updated',
          actorId: authorId,
          nodeId,
          versionId: version!.id,
          data: { path: childPath(target?.path ?? null, slug) },
        });
      }),

    // A node created in the feature is simply forgotten; a node from the base is marked deleted.
    remove: (nodeId, authorId) =>
      edit(async (tx, { tree, changes }) => {
        const current = find(tree, nodeId);
        // History gets one entry per deleted node; nested ones are deleted along with it.
        await logEvent(tx, { changesetId: cs.id, kind: 'doc_deleted', actorId: authorId, nodeId, data: { path: current.path } });
        const created = new Set(changes.filter((c) => c.op === 'create').map((c) => c.nodeId));
        const removed = tree.filter((n) => n.id === nodeId || n.path.startsWith(`${current.path}/`));
        for (const n of removed) {
          if (created.has(n.id)) {
            await tx.delete(changesetChange).where(and(eq(changesetChange.changesetId, cs.id), eq(changesetChange.nodeId, n.id)));
          } else {
            await tx
              .insert(changesetChange)
              .values({ changesetId: cs.id, nodeId: n.id, op: 'delete', baseVersionId: n.versionId, newVersionId: null })
              .onConflictDoUpdate({
                target: [changesetChange.changesetId, changesetChange.nodeId],
                set: { op: 'delete', newVersionId: null },
              });
          }
        }
      }),

    // A draft has no stored search vector: it's built on the fly for the tree's versions, same formula as searchVector in main.ts.
    search: async (text) => {
      const query = searchQuery(text);
      if (!query) return [];
      const { tree } = await featureState(db, cs);
      if (!tree.length) return [];
      const vector = sql`setweight(to_tsvector('simple', replace(${nodeVersion.slug}, '-', ' ')), 'A') || to_tsvector('simple', coalesce(${blob.body}, ''))`;
      const rows = await db
        .select({ versionId: nodeVersion.id, snippet: searchSnippet(blob.body, query) })
        .from(nodeVersion)
        .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
        .where(and(inArray(nodeVersion.id, tree.map((n) => n.versionId)), sql`${vector} @@ ${query}`))
        .orderBy(sql`ts_rank(${vector}, ${query}) desc`, nodeVersion.slug)
        .limit(SEARCH_LIMIT);
      const byVersion = new Map(tree.map((n) => [n.versionId, n]));
      return rows.map(({ versionId, snippet }) => {
        const { id, kind, slug, path } = byVersion.get(versionId)!;
        return { id, kind, slug, path, snippet };
      });
    },

    // The feature's own versions and main's versions from before it started.
    history: or(
      eq(nodeVersion.changesetId, cs.id),
      and(isNull(nodeVersion.changesetId), lte(nodeVersion.createdAt, cs.createdAt)),
    ),
  };
}
