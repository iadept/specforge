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
import { syncBranches } from '../sync/branches.js';
import { repoConfigured, syncMain, syncStatus } from '../sync/main.js';
import type { DocsRepo } from '../sync/repo.js';

const spaceParams = z.object({ id: z.string().uuid() });
type SpaceRow = typeof space.$inferSelect;

// Репозиторий проекта; null — синхронизироваться нечем. GitLab и GitHub вызываются токеном проекта,
// автор коммита — нажавший кнопку. Git-папка на сервере токена не требует.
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

// Почему синхронизироваться нельзя: репозиторий не указан или нечем к нему подключиться.
export function cannotSync(s: SpaceRow): never {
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

  // Новые коммиты ветки по умолчанию → main, затем правки main → один коммит в ветку,
  // затем ветки без фичи → новые фичи.
  app.post('/spaces/:id/sync', async (request) => {
    const { id } = spaceParams.parse(request.params);
    const s = await requireSpace(request, id);
    const repo = (await projectRepo(app, s)) ?? cannotSync(s);
    const { id: userId, name, email } = request.auth!.user;
    const result = await syncMain(app.db, id, repo, { id: userId, name, email });
    const branches = await syncBranches(app.db, id, repo, { id: userId });
    return { ...result, newFeatures: branches.created, failedBranches: branches.failed };
  });
};
