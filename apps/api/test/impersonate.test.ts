import type { MeDto } from '@specforge/shared';
import { describe, expect, it } from 'vitest';
import { client, createUser, login, sessionCookie, setupApp } from './helpers.js';

const ctx = setupApp();

async function setup() {
  const admin = await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  const other = await createUser(ctx.db, { email: 'other-admin@example.com', isAdmin: true });
  const ann = await createUser(ctx.db, { email: 'ann@example.com', mustChangePassword: true });
  const blocked = await createUser(ctx.db, { email: 'blocked@example.com', status: 'blocked' });
  const adminToken = await login(ctx.app, 'admin@example.com');
  return { admin, other, ann, blocked, adminToken, adminApi: client(ctx.app, adminToken) };
}

const impersonate = (token: string, userId: string) =>
  ctx.app.inject({ method: 'POST', url: `/api/admin/users/${userId}/impersonate`, cookies: { sf_session: token } });

describe('log in as', () => {
  it('lets an admin act as a user and return to their own account', async () => {
    const s = await setup();
    const res = await impersonate(s.adminToken, s.ann.id);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as MeDto).impersonator).toMatchObject({ email: 'admin@example.com' });
    const asAnn = client(ctx.app, sessionCookie(res));

    // Видно ровно то, что видит пользователь; пароль сменить не просят и не дают.
    const me = (await asAnn.get('/api/me')).json() as MeDto;
    expect(me.user.email).toBe('ann@example.com');
    expect(me.impersonator!.email).toBe('admin@example.com');
    expect((await asAnn.get('/api/spaces')).statusCode).toBe(200);
    expect((await asAnn.get('/api/admin/users')).statusCode).toBe(403);
    const pw = await asAnn.post('/api/auth/change-password', { currentPassword: 'x', newPassword: 'new-password-1' });
    expect(pw.json().error).toBe('impersonating');

    // Прежняя сессия администратора закрыта.
    expect((await s.adminApi.get('/api/me')).statusCode).toBe(401);

    const back = await asAnn.post('/api/auth/stop-impersonating');
    expect(back.statusCode, back.body).toBe(200);
    expect((back.json() as MeDto)).toMatchObject({ user: { email: 'admin@example.com' }, impersonator: null });
    expect((await client(ctx.app, sessionCookie(back)).get('/api/admin/users')).statusCode).toBe(200);
    // Сессия под пользователем больше не действует.
    expect((await asAnn.get('/api/me')).statusCode).toBe(401);
  });

  it('refuses self, other admins, blocked users and non-admins', async () => {
    const s = await setup();
    expect((await impersonate(s.adminToken, s.admin.id)).json().error).toBe('cannot_impersonate_self');
    expect((await impersonate(s.adminToken, s.other.id)).statusCode).toBe(403);
    expect((await impersonate(s.adminToken, s.blocked.id)).json().error).toBe('user_blocked');
    await createUser(ctx.db, { email: 'bob@example.com' });
    const bobToken = await login(ctx.app, 'bob@example.com');
    expect((await impersonate(bobToken, s.ann.id)).statusCode).toBe(403);
    expect((await client(ctx.app, bobToken).post('/api/auth/stop-impersonating')).json().error).toBe('not_impersonating');
  });

  it('ends when the admin loses admin rights', async () => {
    const s = await setup();
    const asAnn = client(ctx.app, sessionCookie(await impersonate(s.adminToken, s.ann.id)));
    expect((await asAnn.get('/api/me')).statusCode).toBe(200);
    const otherApi = client(ctx.app, await login(ctx.app, 'other-admin@example.com'));
    expect((await otherApi.patch(`/api/admin/users/${s.admin.id}`, { isAdmin: false })).statusCode).toBe(200);
    expect((await asAnn.get('/api/me')).statusCode).toBe(401);
  });
});
