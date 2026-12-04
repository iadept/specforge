import { APP_VERSION } from '@specforge/shared';
import type { MeDto } from '@specforge/shared';
import { describe, expect, it } from 'vitest';
import { user } from '../src/db/schema.js';
import { client, createUser, sessionCookie, setupApp } from './helpers.js';

const ctx = setupApp();

const setup = (payload: unknown) => ctx.app.inject({ method: 'POST', url: '/api/setup', payload: payload as object });
const ADMIN = { name: 'Ann', email: 'Ann@Example.com', password: 'first-admin-1' };

describe('first-launch setup', () => {
  it('creates the first administrator once and signs them in', async () => {
    expect((await ctx.app.inject({ url: '/api/setup' })).json()).toEqual({ needed: true });
    expect((await setup({ ...ADMIN, password: 'short' })).statusCode).toBe(400);

    const res = await setup(ADMIN);
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as MeDto).user).toMatchObject({ email: 'ann@example.com', name: 'Ann', isAdmin: true, mustChangePassword: false });
    const me = await client(ctx.app, sessionCookie(res)).get('/api/me');
    expect(me.json().user.isAdmin).toBe(true);

    expect((await ctx.app.inject({ url: '/api/setup' })).json()).toEqual({ needed: false });
    const again = await setup({ ...ADMIN, email: 'mallory@example.com' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('setup_done');
  });

  it('is closed as soon as any user exists', async () => {
    await createUser(ctx.db, { email: 'someone@example.com' });
    expect((await ctx.app.inject({ url: '/api/setup' })).json()).toEqual({ needed: false });
    expect((await setup(ADMIN)).statusCode).toBe(409);
  });

  it('creates only one administrator under concurrent requests', async () => {
    const results = await Promise.all([1, 2, 3, 4].map((i) => setup({ ...ADMIN, email: `admin${i}@example.com` })));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    expect(await ctx.db.select().from(user)).toHaveLength(1);
  });

  it('tells signed-in users which integrations the server supports', async () => {
    expect((await ctx.app.inject({ url: '/api/server-info' })).statusCode).toBe(401);
    const res = await setup(ADMIN);
    const info = await client(ctx.app, sessionCookie(res)).get('/api/server-info');
    expect(info.json()).toEqual({ version: APP_VERSION, localGit: false, secrets: true });
  });

  it('reports health and version without signing in', async () => {
    expect((await ctx.app.inject({ url: '/api/health' })).json()).toEqual({ status: 'ok', version: APP_VERSION });
  });
});
