import { describe, expect, it } from 'vitest';
import { client, createUser, login, setupApp } from './helpers.js';

const ctx = setupApp();

async function setup() {
  await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  await createUser(ctx.db, { email: 'ann@example.com' });
  await createUser(ctx.db, { email: 'bob@example.com' });
  return {
    admin: client(ctx.app, await login(ctx.app, 'admin@example.com')),
    ann: client(ctx.app, await login(ctx.app, 'ann@example.com')),
    bob: client(ctx.app, await login(ctx.app, 'bob@example.com')),
  };
}

// No project roles: any user sees, creates and configures any project.
describe('spaces', () => {
  it('any user creates projects; slugs are unique', async () => {
    const s = await setup();
    const created = await s.ann.post('/api/spaces', { name: 'Payments', slug: 'payments' });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).not.toHaveProperty('myRole');
    expect((await s.bob.post('/api/spaces', { name: 'Again', slug: 'payments' })).statusCode).toBe(409);
    expect((await s.bob.post('/api/spaces', { name: 'Bad', slug: 'Bad Slug' })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/spaces', payload: { name: 'X', slug: 'x' } })).statusCode).toBe(401);
  });

  it('everyone sees every project and can change its settings', async () => {
    const s = await setup();
    const id: string = (await s.ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id;
    await s.admin.post('/api/spaces', { name: 'Billing', slug: 'billing' });
    for (const api of [s.ann, s.bob, s.admin]) {
      expect((await api.get('/api/spaces')).json().map((p: { slug: string }) => p.slug)).toEqual(['billing', 'payments']);
    }
    const renamed = await s.bob.patch(`/api/spaces/${id}`, { name: 'Payments v2', defaultBranch: 'trunk' });
    expect(renamed.json()).toMatchObject({ name: 'Payments v2', defaultBranch: 'trunk' });
    expect((await s.bob.get('/api/spaces/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    // There are no members anymore.
    expect((await s.ann.get(`/api/spaces/${id}/members`)).statusCode).toBe(404);
  });

  it('summarises open drafts for project cards', async () => {
    const s = await setup();
    const id: string = (await s.ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id;
    const before = Date.now();
    expect((await s.ann.post(`/api/spaces/${id}/changesets`, { title: 'Refunds' })).statusCode).toBe(201);
    expect((await s.bob.post(`/api/spaces/${id}/changesets`, { title: 'Limits' })).statusCode).toBe(201);

    const [card] = (await s.bob.get('/api/spaces')).json();
    expect(card).toMatchObject({ drafts: { draft: 2 } });
    expect(card).not.toHaveProperty('members');
    expect(Date.parse(card.updatedAt)).toBeGreaterThanOrEqual(before - 1000);
  });

  it('lets only admins point a project at a folder on the server', async () => {
    const s = await setup();
    // Without GIT_LOCAL_ROOT such projects are disabled, but the auth check comes first.
    expect((await s.ann.post('/api/spaces', { name: 'X', slug: 'x', gitProvider: 'gitlab', localRepoPath: 'x' })).statusCode).toBe(403);
  });

  it('addresses a project by slug as well as by id', async () => {
    const s = await setup();
    const created = (await s.ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json();
    expect((await s.bob.get('/api/spaces/payments')).json()).toMatchObject({ id: created.id, slug: 'payments' });
    expect((await s.bob.post('/api/spaces/payments/nodes', { parentId: null, kind: 'doc', name: 'Guide' })).statusCode).toBe(201);
    expect((await s.bob.get(`/api/spaces/${created.id}/tree`)).json()).toHaveLength(1);
    expect((await s.bob.patch('/api/spaces/payments', { name: 'Payments v2' })).json().name).toBe('Payments v2');
    expect((await s.bob.get('/api/spaces/nope/tree')).statusCode).toBe(404);
    // Without login: 401, not a hint whether the project exists.
    expect((await ctx.app.inject({ url: '/api/spaces/nope' })).statusCode).toBe(401);
  });
});

