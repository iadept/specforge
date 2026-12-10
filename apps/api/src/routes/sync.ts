import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireSpace } from '../auth/guards.js';
import { gitHostUrl } from '@specforge/shared';
import { type space, spaceGitToken } from '../db/schema.js';
import { HttpError } from '../errors.js';
import { githubApiUrl, githubRepo } from '../github.js';
import { gitlabRepo } from '../gitlab.js';
import { localRepo, localRepoDir } from '../localgit.js';
import { decryptSecret } from '../secrets.js';
import { commitMessage } from '../docs/feature-sync.js';
import { syncProjectInBackground } from '../sync/background.js';
import { syncBranches } from '../sync/branches.js';
import { repoConfigured, syncMain, syncStatus } from '../sync/main.js';
import type { DocsRepo } from '../sync/repo.js';

const spaceParams = z.object({ id: z.string().uuid() });
type SpaceRow = typeof space.$inferSelect;

// Project repo; null: nothing to sync with. GitLab and GitHub are called with the project token,
// the commit author is the user who clicked. A git folder on the server needs no token.
export async function projectRepo(app: FastifyInstance, s: SpaceRow): Promise<DocsRepo | null> {
  const { config, db } = app;
  if (!repoConfigured(s)) return null;
  if (s.gitProvider === 'local') return config.gitLocalRoot ? localRepo(localRepoDir(config.gitLocalRoot, s.localRepoPath!)) : null;
  const key = config.secretsKey;
  if (!key) return null;
  const [found] = await db.select({ token: spaceGitToken.tokenEncrypted }).from(spaceGitToken).where(eq(spaceGitToken.spaceId, s.id)).limit(1);
  if (!found) return null;
  const token = decryptSecret(key, found.token);
  const host = gitHostUrl(s.gitProvider, s.gitHostUrl)!;
  return s.gitProvider === 'github' ? githubRepo(githubApiUrl(host), token, s.githubRepo!) : gitlabRepo(host, token, s.gitlabProjectId!);
}

// Why sync isn't possible: no git integration, no repo specified or no way to connect to it.
export function cannotSync(s: SpaceRow): never {
  if (s.gitProvider === 'none') throw new HttpError(400, 'git_disabled', 'This project has no git integration: its docs live only in Specforge');
  if (s.gitProvider === 'local') {
    if (!s.localRepoPath) throw new HttpError(400, 'local_repo_missing', 'Set the git folder path in the project settings first');
    throw new HttpError(503, 'local_git_unavailable', 'Local git folders are not enabled on this server (GIT_LOCAL_ROOT)');
  }
  if (s.gitProvider === 'github' && !s.githubRepo) throw new HttpError(400, 'github_repo_missing', 'Set the GitHub repository in the project settings first');
  if (s.gitProvider === 'gitlab' && !s.gitlabProjectId) throw new HttpError(400, 'gitlab_project_missing', 'Set the GitLab project ID in the project settings first');
  throw new HttpError(400, 'git_token_missing', 'Add an access token in the project settings first');
}

export const syncRoutes: FastifyPluginAsync = async (app) => {
  app.get('/spaces/:id/sync', async (request) => {
    const { id } = spaceParams.parse(request.params);
    const s = await requireSpace(request, id);
    return syncStatus(app.db, s, await projectRepo(app, s));
  });

  // New commits of the default branch -> main, then main edits -> one commit to the branch,
  // then branches without a feature -> new features. Runs in the background: answers with the status (syncing),
  // the result or error comes in the status once it ends. A click while a sync runs doesn't start another.
  app.post('/spaces/:id/sync', async (request) => {
    const { id } = spaceParams.parse(request.params);
    const s = await requireSpace(request, id);
    const repo = (await projectRepo(app, s)) ?? cannotSync(s);
    const { id: userId, name, email } = request.auth!.user;
    syncProjectInBackground(
      id,
      async () => {
        const result = await syncMain(app.db, id, repo, { id: userId, name, email }, { message: commitMessage(s.featureCommitMessage, s.name) });
        const branches = await syncBranches(app.db, id, repo, { id: userId });
        return { ...result, newFeatures: branches.created, failedBranches: branches.failed };
      },
      (err) => app.log.error({ err, spaceId: id }, 'project sync failed'),
    );
    return syncStatus(app.db, s, repo);
  });
};
