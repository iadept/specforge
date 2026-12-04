import { CLOSED_CHANGESET_STATUSES, type MergeConflictDto, merge3, nodeFile, type TreeNodeDto } from '@specforge/shared';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { blob, changeset, changesetChange, nodeCurrent, nodeVersion, space } from '../db/schema.js';
import { conflict } from '../errors.js';
import { currentRows } from '../sync/main.js';
import { putBlob } from './common.js';
import { featureState, loadChangeset, logEvent, snapshotMain, withPaths } from './feature.js';
import { searchVector } from './main.js';

// Слияние фичи в main и обновление фичи от main. Слияние: её правки применяются к рабочему состоянию main (node_current), в git они уйдут
// обычной синхронизацией проекта. Если узел после старта фичи менялся и в main, поля и текст сливаются
// трёхсторонне (база — версия на старте фичи); пересекающиеся правки — конфликт, и тогда не меняется ничего.

type Values = { parentId: string | null; slug: string; sortKey: string; body: string; meta: Record<string, unknown> };

export class MergeConflicts extends Error {
  constructor(readonly conflicts: MergeConflictDto[]) {
    super('The feature conflicts with main');
  }
}

// Путь на время переноса узлов, чтобы не задеть уникальный индекс (space_id, path); «:» в slug не бывает.
const tmpPath = (id: string) => `:merge/${id}`;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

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
  return (r: TreeNodeDto): Values => ({ parentId: r.parentId, slug: r.slug, sortKey: r.sortKey, ...bodies.get(r.versionId)! });
}

const FIELDS = ['parentId', 'slug', 'sortKey', 'meta'] as const;
const sameValues = (a: Values, b: Values) => a.body === b.body && FIELDS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

// Узел изменён и в main, и в фиче относительно общей базы: каждое поле берётся у той стороны, что его меняла,
// текст сливается построчно. Если обе стороны поменяли одно и то же по-разному — конфликт.
function mergeValues(vb: Values, vm: Values, vf: Values): { ok: true; values: Values } | { ok: false; reason: string } {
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
  if (clashes.length) return { ok: false, reason: `Changed in both main and the feature: ${clashes.join(', ')}` };
  return { ok: true, values: { ...merged, body: body.ok ? body.text : vm.body } };
}

// Дерево должно остаться деревом: родитель — существующая папка, пути не повторяются.
function treeConflicts(rows: Iterable<Omit<TreeNodeDto, 'path'>>, fileOf: (id: string) => string): MergeConflictDto[] {
  const byId = new Map([...rows].map((r) => [r.id, r]));
  const conflicts: MergeConflictDto[] = [];
  for (const r of byId.values()) {
    const parent = r.parentId ? byId.get(r.parentId) : null;
    if (r.parentId && parent?.kind !== 'folder') conflicts.push({ file: fileOf(r.id), reason: 'Its folder no longer exists in main' });
  }
  const taken = new Map<string, string>();
  for (const r of withPaths(byId.values())) {
    const other = taken.get(r.path);
    if (other) conflicts.push({ file: nodeFile(r), reason: `Same path as ${fileOf(other)}` });
    taken.set(r.path, r.id);
  }
  return conflicts;
}

export async function mergeChangeset(db: Db, spaceId: string, changesetId: string, userId: string) {
  return db.transaction(async (tx) => {
    // Слияния и синхронизации одного проекта идут по очереди, правки main в UI ждут.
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
        .values({ nodeId: r.id, parentId: v.parentId, slug: v.slug, sortKey: v.sortKey, blobSha: await putBlob(tx, v.body), meta: v.meta, authorId: userId })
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
      if (c.op === 'delete') {
        if (!m) continue;
        if (!b || m.versionId !== b.versionId) {
          conflicts.push({ file: fileOf(c.nodeId), reason: 'Deleted in the feature but changed in main' });
          continue;
        }
        await tx.delete(nodeCurrent).where(eq(nodeCurrent.nodeId, c.nodeId));
        work.delete(c.nodeId);
        continue;
      }
      if (!f) continue;
      if (!b || !m || m.versionId === b.versionId) {
        if (b && !m) {
          conflicts.push({ file: fileOf(c.nodeId), reason: 'Changed in the feature but deleted in main' });
          continue;
        }
        await apply(f, values(f));
        continue;
      }

      const merged = mergeValues(values(b), values(m), values(f));
      if (!merged.ok) {
        conflicts.push({ file: fileOf(c.nodeId), reason: merged.reason });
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

// Обновление фичи от main: база фичи становится текущим main, её правки переносятся поверх.
// Если узел после старта фичи менялся и в main, правка сливается трёхсторонне; уже попавшая в main — исчезает.
// При конфликте фича не меняется.
export async function rebaseChangeset(db: Db, spaceId: string, changesetId: string, userId: string) {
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
    // Будущее дерево фичи: текущий main и перенесённые правки.
    const rows = new Map<string, Omit<TreeNodeDto, 'path'>>(current.map((r) => [r.id, r]));
    const next: (typeof changesetChange.$inferInsert)[] = [];

    for (const c of changes) {
      const b = inBase.get(c.nodeId);
      const f = inFeature.get(c.nodeId);
      const m = inMain.get(c.nodeId);
      if (c.op === 'create') {
        next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: null, newVersionId: c.newVersionId });
        if (f) rows.set(f.id, f);
        continue;
      }
      if (c.op === 'delete') {
        if (!m) continue;
        if (!b || m.versionId !== b.versionId) {
          conflicts.push({ file: fileOf(c.nodeId), reason: 'Deleted in the feature but changed in main' });
          continue;
        }
        next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: m.versionId, newVersionId: null });
        rows.delete(c.nodeId);
        continue;
      }
      if (!f) continue;
      if (!m || !b) {
        conflicts.push({ file: fileOf(c.nodeId), reason: 'Changed in the feature but deleted in main' });
        continue;
      }
      if (m.versionId === b.versionId) {
        next.push({ changesetId: cs.id, nodeId: c.nodeId, op: c.op, baseVersionId: m.versionId, newVersionId: c.newVersionId });
        rows.set(f.id, f);
        continue;
      }
      const merged = mergeValues(values(b), values(m), values(f));
      if (!merged.ok) {
        conflicts.push({ file: fileOf(c.nodeId), reason: merged.reason });
        continue;
      }
      // Правка фичи уже есть в main — переносить нечего.
      if (sameValues(merged.values, values(m))) continue;
      const v = merged.values;
      const [version] = await tx
        .insert(nodeVersion)
        .values({ nodeId: c.nodeId, parentId: v.parentId, slug: v.slug, sortKey: v.sortKey, blobSha: await putBlob(tx, v.body), meta: v.meta, authorId: userId, changesetId: cs.id })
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
    // count — сколько документов изменилось в main с прошлой базы фичи.
    await logEvent(tx, { changesetId: cs.id, kind: 'rebased', actorId: userId, data: { count: mainChangesSince(base, current) } });
  });
}

// Сколько узлов main изменилось (создано, изменено, удалено) после старта фичи.
export function mainChangesSince(base: Omit<TreeNodeDto, 'path'>[], current: TreeNodeDto[]) {
  const before = new Map(base.map((r) => [r.id, r.versionId]));
  const now = new Map(current.map((r) => [r.id, r.versionId]));
  return [...new Set([...before.keys(), ...now.keys()])].filter((id) => before.get(id) !== now.get(id)).length;
}
