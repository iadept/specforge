import { type FileDiffDto, nodeFile } from '@specforge/shared';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { blob, nodeVersion } from '../db/schema.js';
import { renderFile } from '../sync/files.js';
import { type ChangesetRow, featureState, withPaths } from './feature.js';

// Дифф фичи против её базы: файлы в том виде, в каком они лягут в git.
export async function featureDiff(db: Db, cs: ChangesetRow): Promise<FileDiffDto[]> {
  const { base, changes, tree } = await featureState(db, cs);
  const now = new Map(tree.map((n) => [n.id, n]));
  const before = new Map(withPaths(base).map((n) => [n.id, n]));

  const versionIds = changes.flatMap((c) => [before.get(c.nodeId)?.versionId, now.get(c.nodeId)?.versionId]).filter((v): v is string => Boolean(v));
  const bodies = new Map<string, { body: string }>();
  if (versionIds.length) {
    const rows = await db
      .select({ id: nodeVersion.id, body: blob.body })
      .from(nodeVersion)
      .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
      .where(inArray(nodeVersion.id, versionIds));
    for (const r of rows) bodies.set(r.id, { body: r.body ?? '' });
  }
  const file = (n: (typeof tree)[number] | undefined) => {
    if (!n) return { path: null, text: '' };
    const v = bodies.get(n.versionId)!;
    return { path: nodeFile(n), text: renderFile(v.body) };
  };

  return changes
    .map((c): FileDiffDto | null => {
      const old = before.get(c.nodeId);
      const cur = now.get(c.nodeId);
      const n = cur ?? old;
      if (!n) return null;
      const a = file(old);
      const b = file(cur);
      return { nodeId: c.nodeId, op: c.op, kind: n.kind, oldFile: a.path, newFile: b.path, oldText: a.text, newText: b.text };
    })
    .filter((d): d is FileDiffDto => d !== null)
    .sort((x, y) => (x.newFile ?? x.oldFile)!.localeCompare((y.newFile ?? y.oldFile)!));
}
