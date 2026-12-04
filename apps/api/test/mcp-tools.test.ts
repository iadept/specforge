import type { DocDto } from '@specforge/shared';
import { describe, expect, it } from 'vitest';
import { client, createUser, login, PASSWORD, setupApp } from './helpers.js';

const ctx = setupApp();

// Вызов инструмента MCP со входом по логину и паролю (HTTP Basic).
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

    // Done без git-ветки: только слияние в main.
    const started = await callTool('change_feature', { slug: 'payments', feature: 'Refunds', status: 'in_progress' });
    expect(started).toMatchObject({ isError: false, data: { title: 'Refunds', status: 'in_progress' } });
    expect(started.data.diff).toHaveLength(1);

    const done = await callTool('change_feature', { slug: 'payments', feature: cs.id, status: 'done' });
    expect(done).toMatchObject({ isError: false, data: { status: 'done', git: null } });
    expect((await ann.get(`${base}/nodes/${doc.id}`)).json()).toMatchObject({ body: 'v2' });

    const history = (await ann.get(`${base}/changesets/${cs.id}/history`)).json() as { kind: string; actorName: string }[];
    expect(history.find((e) => e.kind === 'status_changed')).toMatchObject({ actorName: 'ann' });

    // Done — конечный статус.
    const back = await callTool('change_feature', { slug: 'payments', feature: 'Refunds', status: 'in_progress' });
    expect(back.isError).toBe(true);
    expect((await callTool('change_feature', { slug: 'payments', feature: 'Nope', status: 'done' })).isError).toBe(true);
  });
});
