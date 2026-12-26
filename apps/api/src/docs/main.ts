import { type TreeNodeDto, trimBody } from '@specforge/shared';
import { and, eq, isNull, like, ne, or, sql } from 'drizzle-orm';
import { type Db, isUniqueViolation } from '../db/index.js';
import { blob, node, nodeCurrent, nodeVersion } from '../db/schema.js';
import { HttpError, conflict, notFound } from '../errors.js';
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

// File name weighs more than text; hyphens count as spaces so "card-payments" is found by "payments".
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

// Node descendants by path prefix; slug consists of [a-z0-9-], so LIKE needs no escaping.
const descendantsOf = (spaceId: string, path: string) =>
  and(eq(nodeCurrent.spaceId, spaceId), like(nodeCurrent.path, `${path}/%`));

// Slug uniqueness among siblings is enforced by node_current_path_idx; a race becomes 409.
async function guardSlug<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err)) throw slugTakenError();
    throw err;
  }
}

// Working state of main: node_current. Git commit only via the sync button.
export function mainScope(db: Db, spaceId: string): DocScope {
  return {
    // Siblings by name only, byte order as in git and the feature scope.
    tree: () => currentNodes(db).where(eq(nodeCurrent.spaceId, spaceId)).orderBy(sql`${nodeVersion.slug} collate "C"`),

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
              blobSha: await putBlob(tx, trimBody(input.body)),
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
          const text = input.body === undefined ? previous.body : trimBody(input.body);
          const moved = parentId !== current.parentId;
          if (slug === current.slug && !moved && text === previous.body) return;

          let path = current.path;
          if (slug !== current.slug || moved) {
            const target = parentId ? await loadNode(tx, spaceId, parentId) : null;
            assertMoveTarget(current, target);
            if (await slugTaken(tx, spaceId, parentId, slug, nodeId)) throw slugTakenError();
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

    // Uses node_current.search (GIN index), kept up to date on every save and sync.
    search: async (text) => {
      const query = searchQuery(text);
      if (!query) return [];
      return db
        .select({
          id: nodeCurrent.nodeId,
          kind: node.kind,
          slug: nodeVersion.slug,
          path: nodeCurrent.path,
          snippet: searchSnippet(blob.body, query),
        })
        .from(nodeCurrent)
        .innerJoin(nodeVersion, eq(nodeVersion.id, nodeCurrent.nodeVersionId))
        .innerJoin(node, eq(node.id, nodeCurrent.nodeId))
        .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
        .where(and(eq(nodeCurrent.spaceId, spaceId), sql`${nodeCurrent.search} @@ ${query}`))
        .orderBy(sql`ts_rank(${nodeCurrent.search}, ${query}) desc`, nodeCurrent.path)
        .limit(SEARCH_LIMIT);
    },

    // Versions created in feature drafts don't appear in main's history.
    history: isNull(nodeVersion.changesetId),
  };
}
