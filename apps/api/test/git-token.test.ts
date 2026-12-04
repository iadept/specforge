import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { GitTokenStatusDto, SpaceDto } from '@specforge/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spaceGitToken } from '../src/db/schema.js';
import { decryptSecret } from '../src/secrets.js';
import { client, createUser, login, setupApp, testConfig } from './helpers.js';

// Поддельный GitLab: токен → аккаунт; сведения о самом токене есть только у token-pat.
const ACCOUNTS: Record<string, { id: number; username: string }> = {
  'token-pat': { id: 101, username: 'docs-bot' },
  'token-oauth': { id: 102, username: 'ann' },
};

let gitlab: Server;
let gitlabUrl = '';
beforeAll(async () => {
  gitlab = createServer((req, res) => {
    const account = ACCOUNTS[String(req.headers['private-token'])];
    res.setHeader('Content-Type', 'application/json');
    if (!account) return res.writeHead(401).end('{"message":"401 Unauthorized"}');
    if (req.url === '/api/v4/user') {
      return res.end(JSON.stringify({ ...account, name: account.username.toUpperCase(), web_url: `${gitlabUrl}/${account.username}` }));
    }
    if (req.url === '/api/v4/personal_access_tokens/self' && req.headers['private-token'] === 'token-pat') {
      return res.end(JSON.stringify({ name: 'Specforge', scopes: ['api'], expires_at: '2027-01-01' }));
    }
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((resolve) => gitlab.listen(0, '127.0.0.1', resolve));
  gitlabUrl = `http://127.0.0.1:${(gitlab.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => gitlab.close(() => resolve())));

const ctx = setupApp();

async function setup(app = ctx) {
  await createUser(app.db, { email: 'admin@example.com', isAdmin: true });
  await createUser(app.db, { email: 'owner@example.com' });
  await createUser(app.db, { email: 'editor@example.com' });
  const admin = client(app.app, await login(app.app, 'admin@example.com'));
  const created = (await admin.post('/api/spaces', { name: 'Docs', slug: 'docs', gitHostUrl: `${gitlabUrl}/` })).json() as SpaceDto;
  return {
    created,
    url: `/api/spaces/${created.id}/git-token`,
    ownerApi: client(app.app, await login(app.app, 'owner@example.com')),
    editorApi: client(app.app, await login(app.app, 'editor@example.com')),
  };
}

describe('project git token', () => {
  it('verifies the token on the project host, stores it encrypted and never returns it', async () => {
    const s = await setup();
    // Адрес хостинга хранится без завершающего «/».
    expect(s.created.gitHostUrl).toBe(gitlabUrl);
    expect((await s.ownerApi.get(s.url)).json()).toEqual({ provider: 'gitlab', hostUrl: gitlabUrl, available: true, connection: null });
    expect((await s.ownerApi.put(s.url, { token: 'wrong' })).json().error).toBe('invalid_token');

    const res = await s.ownerApi.put(s.url, { token: 'token-pat' });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as GitTokenStatusDto).connection).toMatchObject({
      username: 'docs-bot',
      tokenName: 'Specforge',
      scopes: ['api'],
      expiresAt: '2027-01-01',
      addedBy: 'owner',
    });
    expect(res.body).not.toContain('token-pat');
    const [row] = await ctx.db.select().from(spaceGitToken);
    expect(row!.tokenEncrypted).not.toContain('token-pat');
    expect(decryptSecret(testConfig.secretsKey!, row!.tokenEncrypted)).toBe('token-pat');

    // Ролей нет: видит и меняет токен любой пользователь. Токен без сведений о себе (OAuth) тоже принимается.
    expect((await s.editorApi.get(s.url)).json().connection.username).toBe('docs-bot');
    const replaced = (await s.editorApi.put(s.url, { token: 'token-oauth' })).json() as GitTokenStatusDto;
    expect(replaced.connection).toMatchObject({ username: 'ann', tokenName: null, scopes: null, addedBy: 'editor' });

    expect((await s.ownerApi.delete(s.url)).statusCode).toBe(204);
    expect((await s.ownerApi.get(s.url)).json().connection).toBeNull();
  });

  it('drops the token when the project moves to another host, but keeps it for a new repository on the same host', async () => {
    const s = await setup();
    const base = `/api/spaces/${s.created.id}`;
    await s.ownerApi.put(s.url, { token: 'token-pat' });
    await s.ownerApi.patch(base, { gitlabProjectId: 7 });
    expect((await s.ownerApi.get(s.url)).json().connection).not.toBeNull();

    await s.ownerApi.patch(base, { gitProvider: 'github' });
    expect((await s.ownerApi.get(s.url)).json()).toMatchObject({ provider: 'github', hostUrl: 'https://github.com', connection: null });
    expect((await s.ownerApi.patch(base, { gitHostUrl: 'not a url' })).statusCode).toBe(400);
  });
});

describe('project git token without SECRETS_KEY', () => {
  const noKey = setupApp(() => ({ secretsKey: undefined }));

  it('reports tokens as unavailable', async () => {
    const s = await setup(noKey);
    expect((await s.ownerApi.get(s.url)).json()).toMatchObject({ available: false, connection: null });
    expect((await s.ownerApi.put(s.url, { token: 'token-pat' })).statusCode).toBe(503);
  });
});
