import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createUser, PASSWORD, setupApp } from './helpers.js';

const ctx = setupApp();

const REDIRECT = 'http://localhost:8123/callback';
const VERIFIER = 'v'.repeat(50);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

const form = (data: Record<string, string>) => ({
  payload: new URLSearchParams(data).toString(),
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
});

async function registerClient() {
  const res = await ctx.app.inject({ method: 'POST', url: '/oauth/register', payload: { client_name: 'Test', redirect_uris: [REDIRECT] } });
  expect(res.statusCode).toBe(201);
  return res.json().client_id as string;
}

const authorizeParams = (clientId: string) => ({
  response_type: 'code',
  client_id: clientId,
  redirect_uri: REDIRECT,
  code_challenge: CHALLENGE,
  code_challenge_method: 'S256',
  state: 'xyz',
});

async function signIn(clientId: string, password = PASSWORD) {
  return ctx.app.inject({
    method: 'POST',
    url: '/oauth/authorize',
    ...form({ ...authorizeParams(clientId), email: 'ann@example.com', password }),
  });
}

async function exchange(clientId: string, code: string, verifier = VERIFIER) {
  return ctx.app.inject({
    method: 'POST',
    url: '/oauth/token',
    ...form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier }),
  });
}

const codeFrom = (res: { headers: { location?: unknown } }) => new URL(String(res.headers.location)).searchParams.get('code')!;

const listProjects = (token: string) =>
  ctx.app.inject({
    method: 'POST',
    url: '/mcp',
    headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });

describe('MCP login in the browser', () => {
  it('points an unauthenticated client to the login metadata', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/mcp', payload: {} });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer resource_metadata="http:\/\/.+\/\.well-known\/oauth-protected-resource"$/);

    const meta = await ctx.app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' });
    expect(meta.json().authorization_endpoint).toMatch(/\/oauth\/authorize$/);
  });

  it('shows a login form, then issues a code and tokens that open /mcp', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const clientId = await registerClient();

    const page = await ctx.app.inject({ method: 'GET', url: '/oauth/authorize', query: authorizeParams(clientId) });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('type="password"');

    const signed = await signIn(clientId);
    expect(signed.statusCode).toBe(302);
    expect(new URL(String(signed.headers.location)).searchParams.get('state')).toBe('xyz');

    const tokens = await exchange(clientId, codeFrom(signed));
    expect(tokens.statusCode).toBe(200);
    const { access_token, refresh_token } = tokens.json();

    const tools = await listProjects(access_token);
    expect(tools.statusCode).toBe(200);
    expect(tools.json().result.tools.map((t: { name: string }) => t.name)).toEqual([
      'list_projects',
      'list_features',
      'list_files',
      'search_files',
      'view_file',
      'create_folder',
      'create_file',
      'edit_file',
      'view_feature',
      'change_feature',
    ]);

    const refreshed = await ctx.app.inject({
      method: 'POST',
      url: '/oauth/token',
      ...form({ grant_type: 'refresh_token', refresh_token, client_id: clientId }),
    });
    expect(refreshed.statusCode).toBe(200);
    // The old refresh token no longer works after the exchange.
    const again = await ctx.app.inject({
      method: 'POST',
      url: '/oauth/token',
      ...form({ grant_type: 'refresh_token', refresh_token, client_id: clientId }),
    });
    expect(again.statusCode).toBe(400);
  });

  it('keeps the form with an error on a wrong password', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const res = await signIn(await registerClient(), 'wrong-password');
    expect(res.statusCode).toBe(401);
    expect(res.body).toContain('Invalid email or password');
  });

  it('accepts a code only once and only with the right PKCE verifier', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const clientId = await registerClient();
    const code = codeFrom(await signIn(clientId));
    expect((await exchange(clientId, code, 'x'.repeat(50))).statusCode).toBe(400);
    // A failed attempt burns the code.
    expect((await exchange(clientId, code)).statusCode).toBe(400);

    const code2 = codeFrom(await signIn(clientId));
    expect((await exchange(clientId, code2)).statusCode).toBe(200);
    expect((await exchange(clientId, code2)).statusCode).toBe(400);
  });

  it('never redirects to an unregistered redirect_uri', async () => {
    const clientId = await registerClient();
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/oauth/authorize',
      query: { ...authorizeParams(clientId), redirect_uri: 'http://evil.example/cb' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('stops honoring tokens of a blocked user', async () => {
    const ann = await createUser(ctx.db, { email: 'ann@example.com' });
    const clientId = await registerClient();
    const { access_token } = (await exchange(clientId, codeFrom(await signIn(clientId)))).json();
    const { eq } = await import('drizzle-orm');
    const { user } = await import('../src/db/schema.js');
    await ctx.db.update(user).set({ status: 'blocked' }).where(eq(user.id, ann.id));
    expect((await listProjects(access_token)).statusCode).toBe(401);
  });
});
