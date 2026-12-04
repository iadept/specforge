import type { TreeNodeDto } from '@specforge/shared';
import { and, asc, eq, isNull, like, ne, or, sql } from 'drizzle-orm';
import { type Db, isUniqueViolation } from '../db/index.js';
import { node, nodeCurrent, nodeVersion } from '../db/schema.js';
import { HttpError, conflict, notFound } from '../errors.js';
import {
  assertMoveTarget,
  childPath,
  type DocScope,
  pickSlug,
  putBlob,
  slugTakenError,
  sortKeyAfter,
  type Tx,
  versionBody,
  versionColumns,
} from './common.js';

const currentNodes = (db: Db | Tx) =>
  db
    .select({ ...versionColumns, path: nodeCurrent.path })
    .from(nodeCurrent)
    .innerJoin(nodeVersion, eq(nodeVersion.id, nodeCurrent.nodeVersionId))
    .innerJoin(node, eq(node.id, nodeCurrent.nodeId));

async function loadNode(db: Db | Tx, spaceId: string, nodeId: string, lock = false): Promise<TreeNodeDto> {
  const query = currentNodes(db)
    .where(and(eq(nodeCurrent.spaceId, spaceId), eq(nodeCurrent.nodeId, nodeId)))
    .limit(1);
  const [found] = await (lock ? query.for('update', { of: nodeCurrent }) : query);
  if (!found) throw notFound('Document not found');
  return found;
}

// Имя файла весит больше текста; дефисы — как пробелы, чтобы «card-payments» находилось по «payments».
export const searchVector = (slug: string, body: string) =>
  sql`setweight(to_tsvector('simple', ${slug.replace(/-/g, ' ')}), 'A') || to_tsvector('simple', ${body})`;

const siblingsOf = (spaceId: string, parentId: string | null) =>
  and(eq(nodeCurrent.spaceId, spaceId), parentId ? eq(nodeVersion.parentId, parentId) : isNull(nodeVersion.parentId));

async function slugTaken(tx: Tx, spaceId: string, parentId: string | null, slug: string, exceptNodeId?: string) {
  const [found] = await tx
    .select({ id: nodeCurrent.nodeId })
    .from(nodeCurrent)
    .innerJoin(nodeVersion, eq(nodeVersion.id, nodeCurrent.nodeVersionId))
    .where(
      and(
        siblingsOf(spaceId, parentId),
        eq(nodeVersion.slug, slug),
        exceptNodeId ? ne(nodeCurrent.nodeId, exceptNodeId) : undefined,
      ),
    )
    .limit(1);
  return Boolean(found);
}

async function nextSortKey(tx: Tx, spaceId: string, parentId: string | null) {
  const [row] = await tx
    .select({ max: sql<string | null>`max(${nodeVersion.sortKey})` })
    .from(nodeCurrent)
    .innerJoin(nodeVersion, eq(nodeVersion.id, nodeCurrent.nodeVersionId))
    .where(siblingsOf(spaceId, parentId));
  return sortKeyAfter(row?.max);
}

// Потомки узла по префиксу пути; slug состоит из [a-z0-9-], экранировать LIKE не нужно.
const descendantsOf = (spaceId: string, path: string) =>
  and(eq(nodeCurrent.spaceId, spaceId), like(nodeCurrent.path, `${path}/%`));

// Уникальность slug среди соседей держит индекс node_current_path_idx; гонку превращаем в 409.
async function guardSlug<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err)) throw slugTakenError();
    throw err;
  }
}

// Рабочее состояние main: node_current. Коммит в git — только по кнопке синхронизации.
export function mainScope(db: Db, spaceId: string): DocScope {
  return {
    tree: () => currentNodes(db).where(eq(nodeCurrent.spaceId, spaceId)).orderBy(asc(nodeVersion.sortKey), asc(nodeVersion.slug)),

    node: (nodeId) => loadNode(db, spaceId, nodeId),

    create: (input, authorId) =>
      guardSlug(() =>
        db.transaction(async (tx) => {
          let parentPath: string | null = null;
          if (input.parentId) {
            const parent = await loadNode(tx, spaceId, input.parentId);
            if (parent.kind !== 'folder') throw new HttpError(400, 'parent_not_folder', 'Items can only be nested in a folder');
            parentPath = parent.path;
          }
          const slug = await pickSlug(input, (s) => slugTaken(tx, spaceId, input.parentId, s));

          const [created] = await tx.insert(node).values({ spaceId, kind: input.kind }).returning({ id: node.id });
          const [version] = await tx
            .insert(nodeVersion)
            .values({
              nodeId: created!.id,
              parentId: input.parentId,
              slug,
              sortKey: await nextSortKey(tx, spaceId, input.parentId),
              blobSha: await putBlob(tx, input.body),
              authorId,
            })
            .returning({ id: nodeVersion.id });
          await tx.insert(nodeCurrent).values({
            nodeId: created!.id,
            spaceId,
            nodeVersionId: version!.id,
            path: childPath(parentPath, slug),
            search: searchVector(slug, input.body),
          });
          return created!.id;
        }),
      ),

    update: (nodeId, input, authorId) =>
      guardSlug(() =>
        db.transaction(async (tx) => {
          const current = await loadNode(tx, spaceId, nodeId, true);
          if (current.versionId !== input.baseVersionId) {
            throw conflict('version_conflict', 'The document was changed by someone else. Reload the page and try again.');
          }
          const previous = await versionBody(tx, current.versionId);
          const slug = input.slug ?? current.slug;
          const parentId = input.parentId === undefined ? current.parentId : input.parentId;
          const text = input.body ?? previous.body;
          const moved = parentId !== current.parentId;
          if (slug === current.slug && !moved && text === previous.body) return;

          let path = current.path;
          let sortKey = current.sortKey;
          if (slug !== current.slug || moved) {
            const target = parentId ? await loadNode(tx, spaceId, parentId) : null;
            assertMoveTarget(current, target);
            if (await slugTaken(tx, spaceId, parentId, slug, nodeId)) throw slugTakenError();
            // Перенесённый узел встаёт последним в новой папке.
            if (moved) sortKey = await nextSortKey(tx, spaceId, parentId);
            path = childPath(target?.path ?? null, slug);
            await tx
              .update(nodeCurrent)
              .set({ path: sql`${path} || substr(${nodeCurrent.path}, ${current.path.length + 1})` })
              .where(descendantsOf(spaceId, current.path));
          }

          const [version] = await tx
            .insert(nodeVersion)
            .values({
              nodeId,
              parentId,
              slug,
              sortKey,
              blobSha: await putBlob(tx, text),
              meta: previous.meta,
              authorId,
            })
            .returning({ id: nodeVersion.id });
          await tx
            .update(nodeCurrent)
            .set({ nodeVersionId: version!.id, path, search: searchVector(slug, text) })
            .where(eq(nodeCurrent.nodeId, nodeId));
        }),
      ),

    remove: (nodeId) =>
      db.transaction(async (tx) => {
        const current = await loadNode(tx, spaceId, nodeId, true);
        await tx.delete(nodeCurrent).where(or(eq(nodeCurrent.nodeId, nodeId), descendantsOf(spaceId, current.path)));
      }),

    // Версии, созданные в черновиках фич, в историю main не попадают.
    history: isNull(nodeVersion.changesetId),
  };
}
