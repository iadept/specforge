import { describe, expect, it } from 'vitest';
import { client, createUser, login, PASSWORD, setupApp } from './helpers.js';

const ctx = setupApp();

async function adminApi() {
  const admin = await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  return { admin, api: client(ctx.app, await login(ctx.app, 'admin@example.com')) };
}

describe('admin users', () => {
  it('is forbidden for non-admins', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const api = client(ctx.app, await login(ctx.app, 'ann@example.com'));
    expect((await api.get('/api/admin/users')).statusCode).toBe(403);
    expect((await api.post('/api/admin/users', {})).statusCode).toBe(403);
  });

  it('creates a user who must change the password', async () => {
    const { api } = await adminApi();
    const res = await api.post('/api/admin/users', { email: 'Bob@Example.com', name: 'Bob', password: PASSWORD });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ email: 'bob@example.com', mustChangePassword: true, isAdmin: false });

    const dup = await api.post('/api/admin/users', { email: 'bob@example.com', name: 'Bob', password: PASSWORD });
    expect(dup.statusCode).toBe(409);
  });

  it('blocking a user ends their sessions', async () => {
    const { api } = await adminApi();
    const ann = await createUser(ctx.db, { email: 'ann@example.com' });
    const annApi = client(ctx.app, await login(ctx.app, 'ann@example.com'));
    expect((await annApi.get('/api/me')).statusCode).toBe(200);

    expect((await api.patch(`/api/admin/users/${ann.id}`, { status: 'blocked' })).statusCode).toBe(200);
    expect((await annApi.get('/api/me')).statusCode).toBe(401);
  });

  it('resetting a password forces a change and ends sessions', async () => {
    const { api } = await adminApi();
    const ann = await createUser(ctx.db, { email: 'ann@example.com' });
    const annApi = client(ctx.app, await login(ctx.app, 'ann@example.com'));

    const res = await api.patch(`/api/admin/users/${ann.id}`, { password: 'temporary-pass-1' });
    expect(res.json().mustChangePassword).toBe(true);
    expect((await annApi.get('/api/me')).statusCode).toBe(401);
    await login(ctx.app, 'ann@example.com', 'temporary-pass-1');
  });

  it('protects the last active admin', async () => {
    const { admin, api } = await adminApi();
    const demote = await api.patch(`/api/admin/users/${admin.id}`, { isAdmin: false });
    expect(demote.statusCode).toBe(409);
    expect(demote.json().error).toBe('last_admin');

    const other = await createUser(ctx.db, { email: 'other@example.com', isAdmin: true });
    expect((await api.patch(`/api/admin/users/${other.id}`, { status: 'blocked' })).statusCode).toBe(200);
    expect((await api.patch(`/api/admin/users/${admin.id}`, { status: 'blocked' })).statusCode).toBe(400);
  });

  it('lists active users to everyone, without admin details', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    await createUser(ctx.db, { email: 'gone@example.com', status: 'blocked' });
    const ann = client(ctx.app, await login(ctx.app, 'ann@example.com'));
    expect((await ann.get('/api/users')).json()).toEqual([{ id: expect.any(String), name: 'ann', email: 'ann@example.com' }]);
  });
});
