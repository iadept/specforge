import { createHash } from 'node:crypto';
import {
  type createNodeBody,
  type DocDto,
  SEARCH_MARK_END,
  SEARCH_MARK_START,
  type SearchHitDto,
  slugify,
  type TreeNodeDto,
  type updateNodeBody,
} from '@specforge/shared';
import { eq, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db/index.js';
import { blob, node, nodeVersion, user } from '../db/schema.js';
import { conflict, HttpError } from '../errors.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type CreateNodeInput = z.infer<typeof createNodeBody>;
export type UpdateNodeInput = z.infer<typeof updateNodeBody>;

// Tree the document routes work in: main's working state or a feature draft.
export interface DocScope {
  tree(): Promise<TreeNodeDto[]>;
  // Node in this tree; 404 if it isn't here.
  node(nodeId: string): Promise<TreeNodeDto>;
  create(input: CreateNodeInput, authorId: string): Promise<string>;
  update(nodeId: string, input: UpdateNodeInput, authorId: string): Promise<void>;
  // Removes the node and its descendants; version history is kept.
  remove(nodeId: string, authorId: string): Promise<void>;
  // Full-text search over names and text; best matches first.
  search(query: string): Promise<SearchHitDto[]>;
  // Which node versions are visible in this tree's history.
  history: SQL | undefined;
}


export const versionColumns = {
  id: node.id,
  kind: node.kind,
  parentId: nodeVersion.parentId,
  slug: nodeVersion.slug,
  versionId: nodeVersion.id,
};

export const slugTakenError = () => conflict('slug_taken', 'This folder already has an item with this slug');

// Where a node can be moved: only into a folder and not inside itself.
export function assertMoveTarget(moved: TreeNodeDto, target: TreeNodeDto | null) {
  if (!target) return;
  if (target.kind !== 'folder') throw new HttpError(400, 'parent_not_folder', 'Items can only be nested in a folder');
  if (target.id === moved.id || target.path.startsWith(`${moved.path}/`)) {
    throw new HttpError(400, 'move_into_self', 'A folder can\'t be moved into itself');
  }
}

// An explicit slug must be free; one derived from the name gets a suffix on collision.
export async function pickSlug(input: CreateNodeInput, taken: (slug: string) => Promise<boolean> | boolean) {
  let slug = input.slug ?? slugify(input.name!);
  if (await taken(slug)) {
    if (input.slug) throw slugTakenError();
    const base = slug;
    for (let n = 2; await taken(slug); n++) slug = `${base}-${n}`;
  }
  return slug;
}

export async function putBlob(tx: Tx, body: string) {
  const sha256 = createHash('sha256').update(body).digest('hex');
  await tx.insert(blob).values({ sha256, body }).onConflictDoNothing();
  return sha256;
}

export async function versionBody(db: Db | Tx, versionId: string) {
  const [row] = await db
    .select({ body: blob.body, meta: nodeVersion.meta })
    .from(nodeVersion)
    .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
    .where(eq(nodeVersion.id, versionId));
  return { body: row?.body ?? '', meta: row?.meta ?? {} };
}

export async function readDoc(db: Db, scope: DocScope, nodeId: string): Promise<DocDto> {
  const current = await scope.node(nodeId);
  const [row] = await db
    .select({ body: blob.body, createdAt: nodeVersion.createdAt, authorName: user.name })
    .from(nodeVersion)
    .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
    .leftJoin(user, eq(user.id, nodeVersion.authorId))
    .where(eq(nodeVersion.id, current.versionId));
  return { ...current, body: row?.body ?? '', updatedAt: row!.createdAt.toISOString(), authorName: row?.authorName ?? null };
}

export const childPath = (parentPath: string | null, slug: string) => (parentPath ? `${parentPath}/${slug}` : slug);
export const parentPathOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null);

export const SEARCH_LIMIT = 30;

// Every typed word is a prefix ("pay" finds "payments"), all words must match.
// Words are letters and digits only, so the result is safe to pass to to_tsquery.
export function searchQuery(text: string): SQL | null {
  const words = text.match(/[\p{L}\p{N}]+/gu)?.slice(0, 8);
  if (!words) return null;
  return sql`to_tsquery('simple', ${words.map((w) => `${w}:*`).join(' & ')})`;
}

export const searchSnippet = (body: SQLWrapper, query: SQL) =>
  sql<string>`ts_headline('simple', coalesce(${body}, ''), ${query}, ${`StartSel=${SEARCH_MARK_START}, StopSel=${SEARCH_MARK_END}, MaxFragments=1, MinWords=8, MaxWords=24`})`;
