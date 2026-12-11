import { nodeFile, relinkDoc, type TreeNodeDto } from '@specforge/shared';
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { blob, nodeVersion } from '../db/schema.js';
import { HttpError } from '../errors.js';
import type { DocScope } from './common.js';

// After a move or rename, links between documents are relative paths and break: links to the moved files
// (a folder takes its descendants along) and the moved documents' own links. Each fixed document gets a new version.
// A document edited meanwhile (version conflict) is skipped: the move itself is already saved.
export async function relinkAfterMove(db: Db, scope: DocScope, before: TreeNodeDto[], authorId: string) {
  const after = new Map((await scope.tree()).map((n) => [n.id, n]));
  const files = new Map<string, string>();
  for (const n of before) {
    const now = after.get(n.id);
    if (now) files.set(nodeFile(n), nodeFile(now));
  }
  if ([...files].every(([from, to]) => from === to)) return;

  const nodes = before.filter((n) => after.has(n.id));
  const rows = await db
    .select({ versionId: nodeVersion.id, body: blob.body })
    .from(nodeVersion)
    .innerJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
    .where(inArray(nodeVersion.id, nodes.map((n) => after.get(n.id)!.versionId)));
  const bodies = new Map(rows.map((r) => [r.versionId, r.body]));
  for (const n of nodes) {
    const now = after.get(n.id)!;
    const body = bodies.get(now.versionId);
    if (!body) continue;
    const next = relinkDoc(body, nodeFile(n), nodeFile(now), files);
    if (next === body) continue;
    try {
      await scope.update(n.id, { baseVersionId: now.versionId, body: next }, authorId);
    } catch (err) {
      if (!(err instanceof HttpError && err.code === 'version_conflict')) throw err;
    }
  }
}
