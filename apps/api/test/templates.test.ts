import type { TemplateDto, TemplateListItemDto } from '@specforge/shared';
import { describe, expect, it } from 'vitest';
import { client, createUser, login, setupApp } from './helpers.js';

const ctx = setupApp();

async function setup() {
  await createUser(ctx.db, { email: 'ann@example.com' });
  await createUser(ctx.db, { email: 'bob@example.com' });
  const ann = client(ctx.app, await login(ctx.app, 'ann@example.com'));
  const bob = client(ctx.app, await login(ctx.app, 'bob@example.com'));
  const payments: string = (await ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id;
  const billing: string = (await ann.post('/api/spaces', { name: 'Billing', slug: 'billing' })).json().id;
  return { ann, bob, payments, billing };
}

// No roles: any user sees and edits project templates.
describe('templates', () => {
  it('creates, lists, updates and deletes project templates', async () => {
    const s = await setup();
    const base = `/api/spaces/${s.payments}/templates`;
    const created = await s.ann.post(base, { name: 'Use case', body: '## Actor\n\n## Steps\n' });
    expect(created.statusCode, created.body).toBe(201);
    const t = created.json() as TemplateDto;
    expect(t).toMatchObject({ name: 'Use case', body: '## Actor\n\n## Steps\n' });
    await s.ann.post(base, { name: 'API method', body: '' });

    // By name; by project slug, the same.
    expect(((await s.bob.get('/api/spaces/payments/templates')).json() as TemplateDto[]).map((x) => x.name)).toEqual(['API method', 'Use case']);
    // Templates are bound to the project.
    expect((await s.bob.get(`/api/spaces/${s.billing}/templates`)).json()).toEqual([]);

    const renamed = await s.bob.patch(`${base}/${t.id}`, { name: 'Scenario' });
    expect(renamed.json()).toMatchObject({ name: 'Scenario', body: t.body });
    // Another project's template can't be changed via a foreign URL.
    expect((await s.bob.patch(`/api/spaces/${s.billing}/templates/${t.id}`, { name: 'X' })).statusCode).toBe(404);
    expect((await s.bob.post(base, { name: ' ', body: '' })).statusCode).toBe(400);

    expect((await s.bob.delete(`${base}/${t.id}`)).statusCode).toBe(204);
    expect((await s.bob.delete(`${base}/${t.id}`)).statusCode).toBe(404);
    expect((await s.ann.get(base)).json()).toHaveLength(1);
  });

  it('lists templates of every project with the project name', async () => {
    const s = await setup();
    await s.ann.post(`/api/spaces/${s.payments}/templates`, { name: 'Use case', body: 'x' });
    await s.ann.post(`/api/spaces/${s.billing}/templates`, { name: 'Invoice', body: 'y' });
    const all = (await s.bob.get('/api/templates')).json() as TemplateListItemDto[];
    expect(all.map((t) => [t.spaceSlug, t.name])).toEqual([
      ['billing', 'Invoice'],
      ['payments', 'Use case'],
    ]);
    expect((await ctx.app.inject({ url: '/api/templates' })).statusCode).toBe(401);
  });
});
