import type { DocDto } from '@specforge/shared';
import { describe, expect, it } from 'vitest';
import { client, createUser, login, PASSWORD, setupApp } from './helpers.js';

const ctx = setupApp();

// Calls an MCP tool with login and password auth (HTTP Basic).
async function callTool(name: string, args: Record<string, unknown>) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: `Basic ${Buffer.from(`ann@example.com:${PASSWORD}`).toString('base64')}`,
      accept: 'application/json, text/event-stream',
    },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  expect(res.statusCode, res.body).toBe(200);
  const { result } = res.json() as { result: { content: { text: string }[]; isError?: boolean } };
  return { isError: Boolean(result.isError), data: JSON.parse(result.content[0]!.text) };
}

describe('MCP change_feature', () => {
  it('moves a feature to in progress, then merges it into main on done', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const ann = client(ctx.app, await login(ctx.app, 'ann@example.com'));
    const base = `/api/spaces/${(await ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id}`;
    const doc = (await ann.post(`${base}/nodes`, { parentId: null, kind: 'doc', name: 'Card', body: 'v1' })).json() as DocDto;
    const cs = (await ann.post(`${base}/changesets`, { title: 'Refunds' })).json();
    await ann.patch(`${base}/changesets/${cs.id}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'v2' });

    // Done without a git branch: only a merge into main.
    const started = await callTool('change_feature', { slug: 'payments', feature: 'Refunds', status: 'in_progress' });
    expect(started).toMatchObject({ isError: false, data: { title: 'Refunds', status: 'in_progress' } });
    expect(started.data.diff).toHaveLength(1);

    const done = await callTool('change_feature', { slug: 'payments', feature: cs.id, status: 'done' });
    expect(done).toMatchObject({ isError: false, data: { status: 'done', git: null } });
    expect((await ann.get(`${base}/nodes/${doc.id}`)).json()).toMatchObject({ body: 'v2' });

    const history = (await ann.get(`${base}/changesets/${cs.id}/history`)).json() as { kind: string; actorName: string }[];
    expect(history.find((e) => e.kind === 'status_changed')).toMatchObject({ actorName: 'ann' });

    // Done is a final status.
    const back = await callTool('change_feature', { slug: 'payments', feature: 'Refunds', status: 'in_progress' });
    expect(back.isError).toBe(true);
    expect((await callTool('change_feature', { slug: 'payments', feature: 'Nope', status: 'done' })).isError).toBe(true);
  });
});

describe('MCP file tools', () => {
  it('creates a folder and a file in a feature and edits the file', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const ann = client(ctx.app, await login(ctx.app, 'ann@example.com'));
    const base = `/api/spaces/${(await ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id}`;
    const cs = (await ann.post(`${base}/changesets`, { title: 'Docs' })).json();

    const folder = await callTool('create_folder', { slug: 'payments', feature: 'Docs', name: 'Guides' });
    expect(folder).toMatchObject({ isError: false, data: { path: 'guides/index.md' } });
    const file = await callTool('create_file', { slug: 'payments', feature: cs.id, path: 'guides', name: 'Intro' });
    expect(file).toMatchObject({ isError: false, data: { path: 'guides/intro.md' } });

    const edit = await callTool('edit_file', { slug: 'payments', feature: 'Docs', path: 'guides/intro.md', content: '# Hi' });
    expect(edit.isError).toBe(false);
    const view = await callTool('view_file', { slug: 'payments', feature: 'Docs', path: 'guides/intro.md' });
    expect(view.data.body).toBe('# Hi');

    expect((await callTool('create_file', { slug: 'payments', feature: 'Docs', path: 'nope', name: 'X' })).isError).toBe(true);
    expect((await callTool('edit_file', { slug: 'payments', feature: 'Docs', path: 'nope.md', content: '' })).isError).toBe(true);
  });
});

describe('MCP search_files', () => {
  it('searches main and a feature draft', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const ann = client(ctx.app, await login(ctx.app, 'ann@example.com'));
    const base = `/api/spaces/${(await ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id}`;
    const doc = (await ann.post(`${base}/nodes`, { parentId: null, kind: 'doc', name: 'Card', body: 'alpha refunds' })).json() as DocDto;
    const cs = (await ann.post(`${base}/changesets`, { title: 'Docs' })).json();
    await ann.patch(`${base}/changesets/${cs.id}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'omega' });

    const main = await callTool('search_files', { slug: 'payments', query: 'refund' });
    expect(main).toMatchObject({ isError: false, data: [{ path: 'card.md', kind: 'doc' }] });
    expect(main.data[0].snippet).toContain('«refunds»');
    expect((await callTool('search_files', { slug: 'payments', query: 'omega' })).data).toEqual([]);
    expect((await callTool('search_files', { slug: 'payments', feature: 'Docs', query: 'omega' })).data).toHaveLength(1);
    expect((await callTool('search_files', { slug: 'nope', query: 'x' })).isError).toBe(true);
  });
});

describe('MCP change_feature description', () => {
  it('edits the description without touching the status', async () => {
    await createUser(ctx.db, { email: 'ann@example.com' });
    const ann = client(ctx.app, await login(ctx.app, 'ann@example.com'));
    const base = `/api/spaces/${(await ann.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id}`;
    await ann.post(`${base}/changesets`, { title: 'Refunds' });

    const res = await callTool('change_feature', { slug: 'payments', feature: 'Refunds', description: 'Money back' });
    expect(res).toMatchObject({ isError: false, data: { status: 'draft', description: 'Money back' } });
    const both = await callTool('change_feature', { slug: 'payments', feature: 'Refunds', description: 'v2', status: 'in_progress' });
    expect(both).toMatchObject({ isError: false, data: { status: 'in_progress', description: 'v2' } });
  });
});
