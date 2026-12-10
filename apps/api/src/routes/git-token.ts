import { connectGitTokenBody, type GitConnectionDto, gitHostUrl, type GitTokenStatusDto } from '@specforge/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireSpace } from '../auth/guards.js';
import { space, spaceGitToken, user } from '../db/schema.js';
import { HttpError } from '../errors.js';
import { githubApiUrl, inspectGithubToken } from '../github.js';
import { inspectToken } from '../gitlab.js';
import { encryptSecret } from '../secrets.js';

const spaceParams = z.object({ id: z.string().uuid() });

// Checks the token on the project's hosting: owner, scopes and expiry, if the hosting reports them.
async function inspect(s: typeof space.$inferSelect, token: string) {
  const host = gitHostUrl(s.gitProvider, s.gitHostUrl)!;
  if (s.gitProvider === 'github') {
    const r = await inspectGithubToken(githubApiUrl(host), token);
    return { username: r.user.login, name: r.user.name ?? r.user.login, webUrl: r.user.html_url, tokenName: null, scopes: r.scopes, expiresAt: r.expiresAt };
  }
  const r = await inspectToken(host, token);
  return {
    username: r.user.username,
    name: r.user.name,
    webUrl: r.user.web_url,
    tokenName: r.token?.name ?? null,
    scopes: r.token?.scopes ?? null,
    expiresAt: r.token?.expires_at ?? null,
  };
}

// Project access token for GitLab or GitHub: sync uses it to read and write the repo.
// Its details (not the token itself) are visible to and editable by all users.
export const gitTokenRoutes: FastifyPluginAsync = async (app) => {
  const status = async (s: typeof space.$inferSelect): Promise<GitTokenStatusDto> => {
    const [found] = await app.db
      .select({ token: spaceGitToken, addedBy: user.name })
      .from(spaceGitToken)
      .leftJoin(user, eq(user.id, spaceGitToken.addedBy))
      .where(eq(spaceGitToken.spaceId, s.id))
      .limit(1);
    const t = found?.token;
    const connection: GitConnectionDto | null = t
      ? {
          username: t.username,
          name: t.name,
          webUrl: t.webUrl,
          tokenName: t.tokenName,
          scopes: t.scopes,
          expiresAt: t.expiresAt,
          connectedAt: t.createdAt.toISOString(),
          addedBy: found.addedBy,
        }
      : null;
    return { provider: s.gitProvider, hostUrl: gitHostUrl(s.gitProvider, s.gitHostUrl) ?? '', available: Boolean(app.config.secretsKey), connection };
  };

  app.get('/spaces/:id/git-token', async (request) => {
    const { id } = spaceParams.parse(request.params);
    return status(await requireSpace(request, id));
  });

  // The token is first checked on the project's hosting, then saved encrypted, replacing the previous one.
  app.put('/spaces/:id/git-token', async (request) => {
    const { id } = spaceParams.parse(request.params);
    const s = await requireSpace(request, id);
    if (s.gitProvider === 'local') throw new HttpError(400, 'token_not_needed', 'A local git folder needs no access token');
    if (s.gitProvider === 'none') throw new HttpError(400, 'token_not_needed', 'A project without git integration needs no access token');
    const key = app.config.secretsKey;
    if (!key) throw new HttpError(503, 'secrets_unavailable', 'Access tokens need SECRETS_KEY to be set on the server');
    const { token } = connectGitTokenBody.parse(request.body);
    const values = { tokenEncrypted: encryptSecret(key, token), ...(await inspect(s, token)), addedBy: request.auth!.user.id, createdAt: new Date() };
    await app.db
      .insert(spaceGitToken)
      .values({ spaceId: id, ...values })
      .onConflictDoUpdate({ target: spaceGitToken.spaceId, set: values });
    return status(s);
  });

  app.delete('/spaces/:id/git-token', async (request, reply) => {
    const { id } = spaceParams.parse(request.params);
    await requireSpace(request, id);
    await app.db.delete(spaceGitToken).where(eq(spaceGitToken.spaceId, id));
    return reply.status(204).send();
  });
};
