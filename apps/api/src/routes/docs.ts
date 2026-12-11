import { createNodeBody, updateNodeBody, type VersionDto } from '@specforge/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireSpace } from '../auth/guards.js';
import { blob, nodeVersion, user } from '../db/schema.js';
import { type DocScope, readDoc } from '../docs/common.js';
import { assertOpen, featureScope, loadChangeset } from '../docs/feature.js';
import { syncFeature, syncInBackground } from '../docs/feature-sync.js';
import { mainScope } from '../docs/main.js';
import { relinkAfterMove } from '../docs/relink.js';
import { HttpError, notFound } from '../errors.js';
import { projectRepo } from './sync.js';

const spaceParams = z.object({ id: z.string().uuid() });
const featureParams = spaceParams.extend({ changesetId: z.string().uuid() });
const nodeParams = z.object({ nodeId: z.string().uuid() });
const versionParams = nodeParams.extend({ versionId: z.string().uuid() });

type Access = 'read' | 'edit';
type ResolveScope = (request: FastifyRequest, access: Access) => Promise<DocScope>;

// Tree and document routes under a prefix: the project's main or a feature draft.
// afterChange is called after every tree or document edit.
function docRoutesAt(app: FastifyInstance, prefix: string, resolve: ResolveScope, afterChange?: (request: FastifyRequest) => Promise<void>) {
  app.get(`${prefix}/tree`, async (request) => (await resolve(request, 'read')).tree());

  app.post(`${prefix}/nodes`, async (request, reply) => {
    const scope = await resolve(request, 'edit');
    const body = createNodeBody.parse(request.body);
    const nodeId = await scope.create(body, request.auth!.user.id);
    await afterChange?.(request);
    return reply.status(201).send(await readDoc(app.db, scope, nodeId));
  });

  app.get(`${prefix}/nodes/:nodeId`, async (request) => {
    const { nodeId } = nodeParams.parse(request.params);
    return readDoc(app.db, await resolve(request, 'read'), nodeId);
  });

  // Saving creates a new node version; a git commit happens only via the sync button.
  // A move or rename also fixes links to the moved files across the tree.
  app.patch(`${prefix}/nodes/:nodeId`, async (request) => {
    const { nodeId } = nodeParams.parse(request.params);
    const scope = await resolve(request, 'edit');
    const input = updateNodeBody.parse(request.body);
    const authorId = request.auth!.user.id;
    const before = input.slug !== undefined || input.parentId !== undefined ? await scope.tree() : null;
    await scope.update(nodeId, input, authorId);
    if (before) await relinkAfterMove(app.db, scope, before, authorId);
    await afterChange?.(request);
    return readDoc(app.db, scope, nodeId);
  });

  app.delete(`${prefix}/nodes/:nodeId`, async (request, reply) => {
    const { nodeId } = nodeParams.parse(request.params);
    await (await resolve(request, 'edit')).remove(nodeId, request.auth!.user.id);
    await afterChange?.(request);
    return reply.status(204).send();
  });

  app.get(`${prefix}/nodes/:nodeId/versions`, async (request) => {
    const { nodeId } = nodeParams.parse(request.params);
    const scope = await resolve(request, 'read');
    await scope.node(nodeId);
    const rows = await app.db
      .select({
        id: nodeVersion.id,
        slug: nodeVersion.slug,
        authorName: user.name,
        createdAt: nodeVersion.createdAt,
      })
      .from(nodeVersion)
      .leftJoin(user, eq(user.id, nodeVersion.authorId))
      .where(and(eq(nodeVersion.nodeId, nodeId), scope.history))
      .orderBy(desc(nodeVersion.createdAt));
    return rows.map((r): VersionDto => ({ ...r, createdAt: r.createdAt.toISOString() }));
  });

  app.get(`${prefix}/nodes/:nodeId/versions/:versionId`, async (request) => {
    const { nodeId, versionId } = versionParams.parse(request.params);
    const scope = await resolve(request, 'read');
    await scope.node(nodeId);
    const [row] = await app.db
      .select({
        id: nodeVersion.id,
        slug: nodeVersion.slug,
        authorName: user.name,
        createdAt: nodeVersion.createdAt,
        body: blob.body,
      })
      .from(nodeVersion)
      .leftJoin(user, eq(user.id, nodeVersion.authorId))
      .leftJoin(blob, eq(blob.sha256, nodeVersion.blobSha))
      .where(and(eq(nodeVersion.id, versionId), eq(nodeVersion.nodeId, nodeId), scope.history))
      .limit(1);
    if (!row) throw notFound('Version not found');
    return { ...row, body: row.body ?? '', createdAt: row.createdAt.toISOString() };
  });
}

export const docRoutes: FastifyPluginAsync = async (app) => {
  // No roles: any user edits main and drafts.
  docRoutesAt(app, '/spaces/:id', async (request, access) => {
    const { id } = spaceParams.parse(request.params);
    await requireSpace(request, id);
    return mainScope(app.db, id);
  });

  docRoutesAt(app, '/spaces/:id/changesets/:changesetId', async (request, access) => {
    const { id, changesetId } = featureParams.parse(request.params);
    await requireSpace(request, id);
    const cs = await loadChangeset(app.db, id, changesetId);
    if (access === 'edit') assertOpen(cs);
    return featureScope(app.db, cs);
  }, async (request) => {
    // "Auto sync with git feature on save changes": the edit goes to the feature branch in the background, the answer doesn't wait for git.
    // A git failure doesn't undo the saved edit: the feature stays "has changes" and can be exported with the Sync button.
    const { id, changesetId } = featureParams.parse(request.params);
    const s = await requireSpace(request, id);
    if (!s.autoSyncFeatures) return;
    const { id: authorId, name, email } = request.auth!.user;
    syncInBackground(
      changesetId,
      async () => {
        const repo = await projectRepo(app, s);
        if (!repo) return;
        const cs = await loadChangeset(app.db, id, changesetId);
        if (cs.status === 'done') return;
        // The branch has a commit made outside Specforge: auto-export would overwrite it, so the feature stays "has changes" until a manual Sync.
        const head = cs.gitBranch && cs.headGitSha ? await repo.branchHead(cs.gitBranch) : null;
        if (head && head !== cs.headGitSha) return;
        await syncFeature(app.db, cs, repo, { id: authorId, name, email });
      },
      (err) => {
        if (!(err instanceof HttpError)) app.log.warn({ err }, 'auto sync of the feature failed');
      },
    );
  });
};
