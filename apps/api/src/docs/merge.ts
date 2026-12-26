import { CLOSED_CHANGESET_STATUSES, type ConflictResolution, type MergeConflictDto, merge3, nodeFile, type TreeNodeDto } from '@specforge/shared';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { blob, changeset, changesetChange, nodeCurrent, nodeVersion, space } from '../db/schema.js';
import { conflict } from '../errors.js';
import { currentRows } from '../sync/main.js';
import { putBlob } from './common.js';
import { featureState, loadChangeset, logEvent, snapshotMain, withPaths } from './feature.js';
import { searchVector } from './main.js';

// Merging a feature into main and updating a feature from main. Merge: its edits are applied to main's working state (node_current), they reach git
// via the regular project sync. If a node also changed in main after the feature started, fields and text are merged
// three-way (base is the version at feature start); overlapping edits are a conflict, and then nothing changes.

type Values = { parentId: string | null; slug: string; body: string; meta: Record<string, unknown> };

export class MergeConflicts extends Error {
  constructor(readonly conflicts: MergeConflictDto[]) {
    super('The feature conflicts with main');
  }
}

// Temporary path while moving nodes, to avoid hitting the unique index (space_id, path); slugs never contain ":".
const tmpPath = (id: string) => `:merge/${id}`;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
// By node id.
type Resolutions = Record<string, ConflictResolution>;

async function loadValues(tx: Tx, rows: TreeNodeDto[]) {
  const ids = rows.map((r) => r.versionId);
  const bodies = new Map<string, { body: string; meta: Record<string, unknown> }>();
  if (ids.length) {
    for (const r of await tx
      .select({ id: nodeVersion.id, body: blob.body, meta: nodeVersion.meta })
      .from(nodeVersion)
      .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
      .where(inArray(nodeVersion.id, ids))) {
      bodies.set(r.id, { body: r.body ?? '', meta: (r.meta ?? {}) as Record<string, unknown> });
    }
  }
  return (r: TreeNodeDto): Values => ({ parentId: r.parentId, slug: r.slug, ...bodies.get(r.versionId)! });
}

const FIELDS = ['parentId', 'slug', 'meta'] as const;
const sameValues = (a: Values, b: Values) => a.body === b.body && FIELDS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

// Node changed in both main and the feature relative to the common base: each field is taken from the side that changed it,
// text is merged line by line. If both sides changed the same thing differently, it's a conflict.
// On conflict, partial holds the fields that did merge (clashing ones come from main), for custom text resolutions.
function mergeValues(vb: Values, vm: Values, vf: Values): { ok: true; values: Values } | { ok: false; reason: string; partial: Values } {
  const merged = { ...vm };
  const clashes: string[] = [];
  for (const key of FIELDS) {
    const [bv, mv, fv] = [vb[key], vm[key], vf[key]].map((x) => JSON.stringify(x));
    if (fv === bv) continue;
    if (mv !== bv && mv !== fv) clashes.push(key === 'parentId' ? 'location' : key);
    else (merged as Record<string, unknown>)[key] = vf[key];
  }
  const body = merge3(vb.body, vm.body, vf.body);
  if (!body.ok) clashes.push(`text (${body.conflicts} ${body.conflicts === 1 ? 'place' : 'places'})`);
  const values = { ...merged, body: body.ok ? body.text : vm.body };
  if (clashes.length) return { ok: false, reason: `Changed in both main and the feature: ${clashes.join(', ')}`, partial: values };
  return { ok: true, values };
}

// A conflict of one document, resolvable by the user (by node id).
function nodeConflict(file: string, reason: string, nodeId: string, texts?: { main: string; feature: string }): MergeConflictDto {
  return { file, reason, nodeId, mainText: texts?.main ?? null, featureText: texts?.feature ?? null };
}

// Both sides changed the node: the user's resolution gives the values to take, or null if there is none yet.
// Keeping main means the feature edit is dropped, so the result equals main's values.
function resolveValues(
  resolution: ConflictResolution | undefined,
  merged: { partial: Values },
  vm: Values,
  vf: Values,
): Values | null {
  if (!resolution) return null;
  if ('text' in resolution) return { ...merged.partial, body: resolution.text };
  return resolution.use === 'main' ? vm : vf;
}

// A tree conflict isn't tied to one document: it has no resolution, the user fixes the tree itself.
const treeConflict = (file: string, reason: string): MergeConflictDto => ({ file, reason, nodeId: null, mainText: null, featureText: null });

// The tree must stay a tree: parent is an existing folder, paths don't repeat.
function treeConflicts(rows: Iterable<Omit<TreeNodeDto, 'path'>>, fileOf: (id: string) => string): MergeConflictDto[] {
  const byId = new Map([...rows].map((r) => [r.id, r]));
  const conflicts: MergeConflictDto[] = [];
  for (const r of byId.values()) {
    const parent = r.parentId ? byId.get(r.parentId) : null;
    if (r.parentId && parent?.kind !== 'folder') conflicts.push(treeConflict(fileOf(r.id), 'Its folder no longer exists in main'));
  }
  const taken = new Map<string, string>();
  for (const r of withPaths(byId.values())) {
    const other = taken.get(r.path);
    if (other) conflicts.push(treeConflict(nodeFile(r), `Same path as ${fileOf(other)}`));
    taken.set(r.path, r.id);
  }
  return conflicts;
}

export async function mergeChangeset(db: Db, spaceId: string, changesetId: string, userId: string, resolutions: Resolutions = {}) {
  return db.transaction(async (tx) => {
    // Merges and syncs of one project run one at a time; main edits in the UI wait.
    await tx.select({ id: space.id }).from(space).where(eq(space.id, spaceId)).for('update');
    await tx.select({ id: nodeCurrent.nodeId }).from(nodeCurrent).where(eq(nodeCurrent.spaceId, spaceId)).for('update');
    const cs = await loadChangeset(tx, spaceId, changesetId, true);
    if (CLOSED_CHANGESET_STATUSES.includes(cs.status)) throw conflict('feature_closed', 'This feature is already done');

    const { base, changes, tree } = await featureState(tx, cs);
    const inBase = new Map(withPaths(base).map((r) => [r.id, r]));
    const inFeature = new Map(tree.map((r) => [r.id, r]));
    const current = await currentRows(tx, spaceId);
    const work = new Map(current.map((r) => [r.id, { ...r }]));
    const dbPath = new Map(current.map((r) => [r.id, r.path]));

    const values = await loadValues(tx, [...inBase.values(), ...inFeature.values(), ...current]);

    const conflicts: MergeConflictDto[] = [];
    const fileOf = (id: string) => {
      const r = inFeature.get(id) ?? inBase.get(id) ?? work.get(id);
      return r ? nodeFile(r) : id;
    };
    const apply = async (r: TreeNodeDto, v: Values) => {
      const [version] = await tx
        .insert(nodeVersion)
        .values({ nodeId: r.id, parentId: v.parentId, slug: v.slug, blobSha: await putBlob(tx, v.body), meta: v.meta, authorId: userId })
        .returning({ id: nodeVersion.id });
      const row = { nodeVersionId: version!.id, search: searchVector(v.slug, v.body), path: tmpPath(r.id) };
      if (work.has(r.id)) await tx.update(nodeCurrent).set(row).where(eq(nodeCurrent.nodeId, r.id));
      else await tx.insert(nodeCurrent).values({ nodeId: r.id, spaceId, ...row });
      work.set(r.id, { ...r, ...v, versionId: version!.id });
      dbPath.set(r.id, tmpPath(r.id));
    };

    for (const c of changes) {
      const b = inBase.get(c.nodeId);
      const f = inFeature.get(c.nodeId);
      const m = work.get(c.nodeId);
      const resolution = resolutions[c.nodeId];
      if (c.op === 'delete') {
        if (!m) continue;
        if (!b || m.versionId !== b.versionId) {
          if (resolution && 'use' in resolution) {
            // Keep main: the node stays; keep the feature: it is deleted.
            if (resolution.use === 'feature') {
              await tx.delete(nodeCurrent).where(eq(nodeCurrent.nodeId, c.nodeId));
              work.delete(c.nodeId);
            }
            continue;
          }
          conflicts.push(nodeConflict(fileOf(c.nodeId), 'Deleted in the feature but changed in main', c.nodeId));
          continue;
        }
        await tx.delete(nodeCurrent).where(eq(nodeCurrent.nodeId, c.nodeId));
        work.delete(c.nodeId);
        continue;
      }
      if (!f) continue;
      if (!b || !m || m.versionId === b.versionId) {
        if (b && !m) {
          // Keep main: the node stays deleted; keep the feature: it is restored with the feature edit.
          if (resolution && 'use' in resolution) {
            if (resolution.use === 'feature') await apply(f, values(f));
            continue;
          }
          conflicts.push(nodeConflict(fileOf(c.nodeId), 'Changed in the feature but deleted in main', c.nodeId));
          continue;
        }
        await apply(f, values(f));
        continue;
      }

      const [vm, vf] = [values(m), values(f)];
      const merged = mergeValues(values(b), vm, vf);
      if (!merged.ok) {
        const resolved = resolveValues(resolution, merged, vm, vf);
        if (!resolved) {
          conflicts.push(nodeConflict(fileOf(c.nodeId), merged.reason, c.nodeId, { main: vm.body, feature: vf.body }));
          continue;
        }
        await apply(f, resolved);
        continue;
      }
      await apply(f, merged.values);
    }

    conflicts.push(...treeConflicts(work.values(), fileOf));
    const merged = withPaths(work.values());
    if (conflicts.length) throw new MergeConflicts(conflicts);

    const moved = merged.filter((r) => dbPath.get(r.id) !== r.path);
    for (const r of moved) await tx.update(nodeCurrent).set({ path: tmpPath(r.id) }).where(eq(nodeCurrent.nodeId, r.id));
    for (const r of moved) await tx.update(nodeCurrent).set({ path: r.path }).where(eq(nodeCurrent.nodeId, r.id));

    await tx.update(changeset).set({ status: 'done', updatedAt: new Date() }).where(eq(changeset.id, cs.id));
    await logEvent(tx, { changesetId: cs.id, kind: 'merged', actorId: userId, data: { from: cs.status, to: 'done', count: changes.length } });
    return { applied: changes.length };
  });
}

// Updating a feature from main: the feature base becomes current main, its edits are carried over on top.
// If a node also changed in main after the feature started, the edit is merged three-way; one already in main disappears.
// On conflict the feature is unchanged.
export async function rebaseChangeset(db: Db, spaceId: string, changesetId: string, userId: string, resolutions: Resolutions = {}) {
  return db.transaction(async (tx) => {
    await tx.select({ id: space.id }).from(space).where(eq(space.id, spaceId)).for('update');
    await tx.select({ id: nodeCurrent.nodeId }).from(nodeCurrent).where(eq(nodeCurrent.spaceId, spaceId)).for('update');
    const cs = await loadChangeset(tx, spaceId, changesetId, true);
    if (CLOSED_CHANGESET_STATUSES.includes(cs.status)) throw conflict('feature_closed', 'This feature is already done');

    const { base, changes, tree } = await featureState(tx, cs);
    const inBase = new Map(withPaths(base).map((r) => [r.id, r]));
    const inFeature = new Map(tree.map((r) => [r.id, r]));
    const current = await currentRows(tx, spaceId);
    const inMain = new Map(current.map((r) => [r.id, r]));
    const values = await loadValues(tx, [...inBase.values(), ...inFeature.values(), ...current]);

    const conflicts: MergeConflictDto[] = [];
    const fileOf = (id: string) => {
      const r = inFeature.get(id) ?? inBase.get(id) ?? inMain.get(id);
      return r ? nodeFile(r) : id;
    };
    // Future feature tree: current main plus the carried-over edits.
    const rows = new Map<string, Omit<TreeNodeDto, 'path'>>(current.map((r) => [r.id, r]));
    const next: (typeof changesetChange.$inferInsert)[] = [];

    for (const c of changes) {
      const b = inBase.get(c.nodeId);
      const f = inFeature.get(c.nodeId);
      const m = inMain.get(c.nodeId);
      const resolution = resolutions[c.nodeId];
      if (c.op === 'create') {
        next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: null, newVersionId: c.newVersionId });
        if (f) rows.set(f.id, f);
        continue;
      }
      if (c.op === 'delete') {
        if (!m) continue;
        if (!b || m.versionId !== b.versionId) {
          // Keep main: the feature no longer deletes the node; keep the feature: it stays deleted on top of the new main.
          if (resolution && 'use' in resolution) {
            if (resolution.use === 'feature') {
              next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: m.versionId, newVersionId: null });
              rows.delete(c.nodeId);
            }
            continue;
          }
          conflicts.push(nodeConflict(fileOf(c.nodeId), 'Deleted in the feature but changed in main', c.nodeId));
          continue;
        }
        next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: m.versionId, newVersionId: null });
        rows.delete(c.nodeId);
        continue;
      }
      if (!f) continue;
      if (!m || !b) {
        if (!m && resolution && 'use' in resolution) {
          // Keep main: it stays deleted; keep the feature: the node comes back as created by the feature.
          if (resolution.use === 'feature') {
            next.push({ changesetId: cs.id, nodeId: c.nodeId, op: 'create', baseVersionId: null, newVersionId: c.newVersionId });
            rows.set(f.id, f);
          }
          continue;
        }
        conflicts.push(nodeConflict(fileOf(c.nodeId), 'Changed in the feature but deleted in main', c.nodeId));
        continue;
      }
      if (m.versionId === b.versionId) {
        next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: m.versionId, newVersionId: c.newVersionId });
        rows.set(f.id, f);
        continue;
      }
      const [vm, vf] = [values(m), values(f)];
      const merged = mergeValues(values(b), vm, vf);
      let v: Values;
      if (merged.ok) v = merged.values;
      else {
        const resolved = resolveValues(resolution, merged, vm, vf);
        if (!resolved) {
          conflicts.push(nodeConflict(fileOf(c.nodeId), merged.reason, c.nodeId, { main: vm.body, feature: vf.body }));
          continue;
        }
        v = resolved;
      }
      // The feature edit is already in main: nothing to carry over.
      if (sameValues(v, vm)) continue;
      const [version] = await tx
        .insert(nodeVersion)
        .values({ nodeId: c.nodeId, parentId: v.parentId, slug: v.slug, blobSha: await putBlob(tx, v.body), meta: v.meta, authorId: userId, changesetId: cs.id })
        .returning({ id: nodeVersion.id });
      next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: m.versionId, newVersionId: version!.id });
      rows.set(c.nodeId, { ...f, ...v, versionId: version!.id });
    }

    conflicts.push(...treeConflicts(rows.values(), fileOf));
    if (conflicts.length) throw new MergeConflicts(conflicts);

    const baseSnapshotId = await snapshotMain(tx, spaceId, userId);
    await tx.delete(changesetChange).where(eq(changesetChange.changesetId, cs.id));
    if (next.length) await tx.insert(changesetChange).values(next);
    await tx.update(changeset).set({ baseSnapshotId, updatedAt: new Date() }).where(eq(changeset.id, cs.id));
    // count is how many documents changed in main since the feature's previous base.
    await logEvent(tx, { changesetId: cs.id, kind: 'rebased', actorId: userId, data: { count: mainChangesSince(base, current) } });
  });
}

// How many main nodes changed (created, modified, deleted) after the feature started.
export function mainChangesSince(base: Omit<TreeNodeDto, 'path'>[], current: TreeNodeDto[]) {
  const before = new Map(base.map((r) => [r.id, r.versionId]));
  const now = new Map(current.map((r) => [r.id, r.versionId]));
  return [...new Set([...before.keys(), ...now.keys()])].filter((id) => before.get(id) !== now.get(id)).length;
}
