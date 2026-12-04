import { and, eq, gt } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { checkCredentials } from '../auth/credentials.js';
import { CODE_TTL_SEC, hashSecret, issueTokens, newSecret, pkceChallenge } from '../auth/oauth.js';
import { oauthClient, oauthCode, oauthToken } from '../db/schema.js';
import { HttpError } from '../errors.js';

export const baseUrl = (request: FastifyRequest) => request.server.config.publicUrl ?? `${request.protocol}://${request.host}`;

const oauthError = (status: number, error: string, description: string) => new HttpError(status, error, description);

const registerBody = z.object({
  client_name: z.string().trim().max(200).optional(),
  redirect_uris: z
    .array(z.string().url().refine((u) => !u.includes('#'), 'must not contain a fragment'))
    .min(1)
    .max(10),
});

const authorizeQuery = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1),
  redirect_uri: z.string().min(1),
  code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(2000).optional(),
});
type AuthorizeParams = z.infer<typeof authorizeQuery>;

const tokenBody = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: z.string().min(1),
    redirect_uri: z.string().min(1),
    client_id: z.string().min(1),
    code_verifier: z.string().min(43).max(128),
  }),
  z.object({ grant_type: z.literal('refresh_token'), refresh_token: z.string().min(1), client_id: z.string().min(1) }),
]);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function loginPage(params: AuthorizeParams, clientName: string, error?: string) {
  const hidden = Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(String(v))}">`)
    .join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to Specforge</title>
<style>
body{font:15px system-ui,sans-serif;background:#f5f5f6;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#fff;padding:32px;border-radius:12px;box-shadow:0 1px 8px #0002;width:320px;display:grid;gap:12px}
h1{font-size:20px;margin:0}p{margin:0;color:#555}label{display:grid;gap:4px}
input:not([type=hidden]){padding:8px;border:1px solid #bbb;border-radius:6px;font:inherit}
button{padding:10px;border:0;border-radius:6px;background:#1f5eff;color:#fff;font:inherit;cursor:pointer}
.err{color:#c62828}
</style></head><body>
<form method="post" action="/oauth/authorize">
<h1>Sign in to Specforge</h1>
<p><b>${esc(clientName)}</b> requests access to your documentation.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
${hidden}
<label>Email<input name="email" type="email" autocomplete="username" required autofocus></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
<button type="submit">Sign in and allow</button>
</form></body></html>`;
}

function sendPage(reply: FastifyReply, html: string, status = 200) {
  return reply
    .status(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('x-frame-options', 'DENY')
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action *; frame-ancestors 'none'")
    .send(html);
}

// MCP-клиент (Claude Code, Cursor и др.) находит эти адреса сам: сервер отвечает 401 на /mcp,
// клиент читает метаданные, регистрируется, открывает браузер на /oauth/authorize и обменивает код на токен.
export const oauthRoutes: FastifyPluginAsync = async (app) => {
  // Формы входа и запрос токена приходят как application/x-www-form-urlencoded.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  const protectedResource = async (request: FastifyRequest) => ({
    resource: `${baseUrl(request)}/mcp`,
    authorization_servers: [baseUrl(request)],
    bearer_methods_supported: ['header'],
  });
  app.get('/.well-known/oauth-protected-resource', protectedResource);
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResource);

  app.get('/.well-known/oauth-authorization-server', async (request) => {
    const base = baseUrl(request);
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    };
  });

  // Динамическая регистрация клиента (RFC 7591): публичные клиенты без секрета.
  app.post(
    '/oauth/register',
    { config: { rateLimit: { max: app.config.loginRateLimit, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const parsed = registerBody.safeParse(request.body);
      if (!parsed.success) throw oauthError(400, 'invalid_client_metadata', 'redirect_uris is required');
      const name = parsed.data.client_name || 'MCP client';
      const [client] = await app.db
        .insert(oauthClient)
        .values({ id: newSecret(), name, redirectUris: parsed.data.redirect_uris })
        .returning();
      return reply.status(201).send({
        client_id: client!.id,
        client_name: name,
        redirect_uris: client!.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
    },
  );

  // Параметры проверяем до показа формы: на непроверенный redirect_uri не перенаправляем никогда.
  async function loadAuthorize(raw: unknown) {
    const parsed = authorizeQuery.safeParse(raw);
    if (!parsed.success) throw oauthError(400, 'invalid_request', 'Invalid authorization request');
    const [client] = await app.db.select().from(oauthClient).where(eq(oauthClient.id, parsed.data.client_id)).limit(1);
    if (!client) throw oauthError(400, 'invalid_client', 'Unknown client');
    if (!client.redirectUris.includes(parsed.data.redirect_uri)) throw oauthError(400, 'invalid_request', 'redirect_uri is not registered');
    return { params: parsed.data, client };
  }

  app.get('/oauth/authorize', async (request, reply) => {
    const { params, client } = await loadAuthorize(request.query);
    return sendPage(reply, loginPage(params, client.name));
  });

  app.post(
    '/oauth/authorize',
    { config: { rateLimit: { max: app.config.loginRateLimit, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = request.body as Record<string, string> | undefined;
      const { params, client } = await loadAuthorize(body);
      let userId: string;
      try {
        const found = await checkCredentials(app.db, String(body?.email ?? ''), String(body?.password ?? ''));
        userId = found.id;
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        return sendPage(reply, loginPage(params, client.name, err.message), 401);
      }
      const code = newSecret();
      await app.db.insert(oauthCode).values({
        codeHash: hashSecret(code),
        clientId: client.id,
        userId,
        redirectUri: params.redirect_uri,
        codeChallenge: params.code_challenge,
        expiresAt: new Date(Date.now() + CODE_TTL_SEC * 1000),
      });
      const target = new URL(params.redirect_uri);
      target.searchParams.set('code', code);
      if (params.state) target.searchParams.set('state', params.state);
      return reply.header('cache-control', 'no-store').redirect(target.toString(), 302);
    },
  );

  app.post(
    '/oauth/token',
    { config: { rateLimit: { max: app.config.loginRateLimit * 6, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const parsed = tokenBody.safeParse(request.body);
      if (!parsed.success) throw oauthError(400, 'invalid_request', 'Invalid token request');
      const body = parsed.data;
      reply.header('cache-control', 'no-store');

      if (body.grant_type === 'authorization_code') {
        // Код одноразовый: удаление и проверка — одним запросом, чтобы второй обмен не прошёл.
        const [code] = await app.db
          .delete(oauthCode)
          .where(and(eq(oauthCode.codeHash, hashSecret(body.code)), gt(oauthCode.expiresAt, new Date())))
          .returning();
        if (
          !code ||
          code.clientId !== body.client_id ||
          code.redirectUri !== body.redirect_uri ||
          code.codeChallenge !== pkceChallenge(body.code_verifier)
        ) {
          throw oauthError(400, 'invalid_grant', 'Invalid or expired code');
        }
        return issueTokens(app.db, code.clientId, code.userId);
      }

      // Refresh-токен меняется при каждом использовании.
      const [old] = await app.db
        .delete(oauthToken)
        .where(
          and(
            eq(oauthToken.tokenHash, hashSecret(body.refresh_token)),
            eq(oauthToken.kind, 'refresh'),
            eq(oauthToken.clientId, body.client_id),
            gt(oauthToken.expiresAt, new Date()),
          ),
        )
        .returning();
      if (!old) throw oauthError(400, 'invalid_grant', 'Invalid or expired refresh token');
      return issueTokens(app.db, old.clientId, old.userId);
    },
  );
};
