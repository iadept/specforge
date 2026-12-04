import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { session, user } from '../src/db/schema.js';
import { client, createUser, login, PASSWORD, setupApp } from './helpers.js';

const ctx = setupApp();

describe('login and logout', () => {
  it('logs in case-insensitively and returns the profile', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'Ann@Example.com', password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe('ann@example.com');

    const me = await client(ctx.app, res.cookies[0]!.value).get('/api/me');
    expect(me.statusCode).toBe(200);
  });

  it('rejects a wrong password', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'ann@example.com', password: 'wrong-password' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('invalid_credentials');
  });

  it('rejects a blocked user', async () => {
    await createUser(ctx.db, { email: 'ann@example.com', status: 'blocked' });
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'ann@example.com', password: PASSWORD },
    });
    expect(res.statusCode).toBe(403);
  });

  it('ignores expired sessions', async () => {
    const u = await createUser(ctx.db, { email: 'ann@example.com' });
    const token = await login(ctx.app, 'ann@example.com');
    await ctx.db.update(session).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(session.userId, u.id));
    expect((await client(ctx.app, token).get('/api/me')).statusCode).toBe(401);
  });

  it('invalidates the session on logout', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const token = await login(ctx.app, 'ann@example.com');
    const api = client(ctx.app, token);
    expect((await api.post('/api/auth/logout')).statusCode).toBe(204);
    expect((await api.get('/api/me')).statusCode).toBe(401);
  });
});

describe('forced password change', () => {
  it('blocks other routes until the password is changed', async () => {
    await createUser(ctx.db, { email: 'ann@example.com', mustChangePassword: true });
    const token = await login(ctx.app, 'ann@example.com');
    const api = client(ctx.app, token);

    expect((await api.get('/api/me')).statusCode).toBe(200);
    const blocked = await api.get('/api/spaces');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe('password_change_required');

    const weak = await api.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: '7-chars' });
    expect(weak.statusCode).toBe(400);

    const changed = await api.post('/api/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: '8-chars!',
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().user.mustChangePassword).toBe(false);
    expect((await api.get('/api/spaces')).statusCode).toBe(200);
  });

  it('logs out other sessions after a password change', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const first = await login(ctx.app, 'ann@example.com');
    const second = await login(ctx.app, 'ann@example.com');
    await client(ctx.app, first).post('/api/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: 'brand-new-password',
    });
    expect((await client(ctx.app, first).get('/api/me')).statusCode).toBe(200);
    expect((await client(ctx.app, second).get('/api/me')).statusCode).toBe(401);
  });
});
