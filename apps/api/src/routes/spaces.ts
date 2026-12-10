import { createSpaceBody, gitHostUrl, type SpaceCardDto, type SpaceDto, updateSpaceBody } from '@specforge/shared';
import { and, asc, eq, gt, inArray, max, notInArray, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireSpace, requireUser } from '../auth/guards.js';
import { type Db, isUniqueViolation } from '../db/index.js';
import { changeset, node, nodeVersion, space, spaceGitToken, syncState } from '../db/schema.js';
import { conflict, forbidden, HttpError, notFound } from '../errors.js';

const spaceParams = z.object({ id: z.string().uuid() });

type SpaceRow = typeof space.$inferSelect;

const toSpaceDto = (s: SpaceRow): SpaceDto => ({
  id: s.id,
  name: s.name,
  slug: s.slug,
  gitProvider: s.gitProvider,
  gitHostUrl: gitHostUrl(s.gitProvider, s.gitHostUrl),
  gitlabProjectId: s.gitlabProjectId,
  githubRepo: s.githubRepo,
  localRepoPath: s.localRepoPath,
  gitUrl: s.gitUrl,
  defaultBranch: s.defaultBranch,
  createBranchOnCreate: s.createBranchOnCreate,
  autoSyncFeatures: s.autoSyncFeatures,
  deleteBranchOnDone: s.deleteBranchOnDone,
  deleteBranchOnDelete: s.deleteBranchOnDelete,
  featureCommitMessage: s.featureCommitMessage,
  featureDoneCommitMessage: s.featureDoneCommitMessage,
});

// Summary for cards in the project list: drafts by status, last edit.
async function spaceCards(db: Db, rows: SpaceRow[]): Promise<SpaceCardDto[]> {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return [];
  const [drafts, docEdits, draftEdits] = await Promise.all([
    db
      .select({ spaceId: changeset.spaceId, status: changeset.status, count: sql<number>`count(*)::int` })
      .from(changeset)
      .where(
        and(
          inArray(changeset.spaceId, ids),
          or(
            notInArray(changeset.status, ['done']),
            and(eq(changeset.status, 'done'), gt(changeset.updatedAt, sql`now() - interval '7 days'`)),
          ),
        ),
      )
      .groupBy(changeset.spaceId, changeset.status),
    db
      .select({ spaceId: node.spaceId, at: max(nodeVersion.createdAt) })
      .from(nodeVersion)
      .innerJoin(node, eq(node.id, nodeVersion.nodeId))
      .where(inArray(node.spaceId, ids))
      .groupBy(node.spaceId),
    db
      .select({ spaceId: changeset.spaceId, at: max(changeset.updatedAt) })
      .from(changeset)
      .where(inArray(changeset.spaceId, ids))
      .groupBy(changeset.spaceId),
  ]);

  return rows.map((s) => {
    const edits = [...docEdits, ...draftEdits].filter((e) => e.spaceId === s.id && e.at).map((e) => e.at!.getTime());
    return {
      ...toSpaceDto(s),
      drafts: Object.fromEntries(drafts.filter((d) => d.spaceId === s.id).map((d) => [d.status, d.count])),
      updatedAt: new Date(Math.max(s.createdAt.getTime(), ...edits)).toISOString(),
    };
  });
}

// A git folder on the server is available only if GIT_LOCAL_ROOT is set.
function assertProviderAvailable(provider: SpaceRow['gitProvider'], gitLocalRoot: string | undefined) {
  if (provider === 'local' && !gitLocalRoot) {
    throw new HttpError(400, 'local_git_unavailable', 'Local git folders are not enabled on this server (GIT_LOCAL_ROOT)');
  }
}

// Which repo is synced: when it changes, the old sync point doesn't apply to the new one.
type RepoFields = Pick<SpaceRow, 'gitProvider' | 'gitHostUrl' | 'gitlabProjectId' | 'githubRepo' | 'localRepoPath'>;
const repoIdentity = (s: RepoFields) =>
  s.gitProvider === 'none'
    ? 'none'
    : s.gitProvider === 'local'
      ? `local:${s.localRepoPath}`
      : `${hostIdentity(s)}/${s.gitProvider === 'gitlab' ? s.gitlabProjectId : s.githubRepo}`;
// A token works on one hosting: when the hosting or its URL changes, the old token is deleted.
const hostIdentity = (s: RepoFields) => `${s.gitProvider}:${gitHostUrl(s.gitProvider, s.gitHostUrl)}`;

export async function loadSpace(db: Db, id: string) {
  const [found] = await db.select().from(space).where(eq(space.id, id)).limit(1);
  if (!found) throw notFound('Project not found');
  return found;
}

// Only an admin sets the folder on the server's disk: otherwise anyone could point a project at someone else's repo.
function assertCanSetLocalPath(request: FastifyRequest) {
  if (!requireUser(request).user.isAdmin) throw forbidden('Only an administrator can set the server git folder');
}

// No roles in projects: any user sees, creates and configures any project.
export const spaceRoutes: FastifyPluginAsync = async (app) => {
  app.get('/spaces', async (request) => {
    requireUser(request);
    return spaceCards(app.db, await app.db.select().from(space).orderBy(asc(space.name)));
  });

  app.post('/spaces', async (request, reply) => {
    requireUser(request);
    const body = createSpaceBody.parse(request.body);
    assertProviderAvailable(body.gitProvider, app.config.gitLocalRoot);
    if (body.localRepoPath) assertCanSetLocalPath(request);
    try {
      const [created] = await app.db
        .insert(space)
        .values({
          name: body.name,
          slug: body.slug,
          gitProvider: body.gitProvider,
          gitHostUrl: body.gitHostUrl,
          gitlabProjectId: body.gitlabProjectId,
          githubRepo: body.githubRepo,
          localRepoPath: body.localRepoPath,
          gitUrl: body.gitUrl,
          defaultBranch: body.defaultBranch,
        })
        .returning();
      return reply.status(201).send(toSpaceDto(created!));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('slug_taken', 'A project with this slug already exists');
      throw err;
    }
  });

  app.get('/spaces/:id', async (request) => {
    const { id } = spaceParams.parse(request.params);
    return toSpaceDto(await requireSpace(request, id));
  });

  app.patch('/spaces/:id', async (request) => {
    const { id } = spaceParams.parse(request.params);
    const current = await requireSpace(request, id);
    const body = updateSpaceBody.parse(request.body);
    if (Object.values(body).every((v) => v === undefined)) return toSpaceDto(current);
    if (body.gitProvider && body.gitProvider !== current.gitProvider) assertProviderAvailable(body.gitProvider, app.config.gitLocalRoot);
    if (body.localRepoPath !== undefined && body.localRepoPath !== current.localRepoPath) assertCanSetLocalPath(request);
    // One hosting's URL doesn't fit another: without a new URL the default is used (gitlab.com, github.com).
    const values = body.gitProvider && body.gitProvider !== current.gitProvider && body.gitHostUrl === undefined ? { ...body, gitHostUrl: null } : body;
    const updated = await app.db.transaction(async (tx) => {
      const [row] = await tx.update(space).set(values).where(eq(space.id, id)).returning();
      if (repoIdentity(row!) !== repoIdentity(current)) await tx.delete(syncState).where(eq(syncState.spaceId, id));
      if (hostIdentity(row!) !== hostIdentity(current)) await tx.delete(spaceGitToken).where(eq(spaceGitToken.spaceId, id));
      return row!;
    });
    return toSpaceDto(updated);
  });
};
