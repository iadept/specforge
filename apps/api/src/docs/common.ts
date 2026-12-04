import { createHash } from 'node:crypto';
import { type createNodeBody, type DocDto, slugify, type TreeNodeDto, type updateNodeBody } from '@specforge/shared';
import { eq, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../db/index.js';
import { blob, node, nodeVersion, user } from '../db/schema.js';
import { conflict, HttpError } from '../errors.js';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type CreateNodeInput = z.infer<typeof createNodeBody>;
export type UpdateNodeInput = z.infer<typeof updateNodeBody>;

// Дерево, в котором работают маршруты документов: рабочее состояние main или черновик фичи.
export interface DocScope {
  tree(): Promise<TreeNodeDto[]>;
  // Узел в этом дереве; 404, если его здесь нет.
  node(nodeId: string): Promise<TreeNodeDto>;
  create(input: CreateNodeInput, authorId: string): Promise<string>;
  update(nodeId: string, input: UpdateNodeInput, authorId: string): Promise<void>;
  // Убирает узел и его потомков; история версий сохраняется.
  remove(nodeId: string, authorId: string): Promise<void>;
  // Какие версии узла видны в истории этого дерева.
  history: SQL | undefined;
}

const SORT_STEP = 10;
const SORT_KEY_WIDTH = 10;

export const versionColumns = {
  id: node.id,
  kind: node.kind,
  parentId: nodeVersion.parentId,
  slug: nodeVersion.slug,
  sortKey: nodeVersion.sortKey,
  versionId: nodeVersion.id,
};

export const slugTakenError = () => conflict('slug_taken', 'This folder already has an item with this slug');

// Куда можно перенести узел: только в папку и не внутрь самого себя.
export function assertMoveTarget(moved: TreeNodeDto, target: TreeNodeDto | null) {
  if (!target) return;
  if (target.kind !== 'folder') throw new HttpError(400, 'parent_not_folder', 'Items can only be nested in a folder');
  if (target.id === moved.id || target.path.startsWith(`${moved.path}/`)) {
    throw new HttpError(400, 'move_into_self', 'A folder can\'t be moved into itself');
  }
}

export const sortKeyAfter = (max: string | null | undefined) =>
  String((max ? Number.parseInt(max, 10) : 0) + SORT_STEP).padStart(SORT_KEY_WIDTH, '0');

// Явно заданный slug должен быть свободен; выведенный из имени при совпадении получает суффикс.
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
