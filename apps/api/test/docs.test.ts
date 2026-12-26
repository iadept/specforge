import type { DocDto, TreeNodeDto, VersionDetailDto, VersionDto } from '@specforge/shared';
import { describe, expect, it } from 'vitest';
import { client, createUser, login, setupApp } from './helpers.js';

const ctx = setupApp();

async function setup() {
  await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  await createUser(ctx.db, { email: 'owner@example.com' });
  await createUser(ctx.db, { email: 'editor@example.com' });
  await createUser(ctx.db, { email: 'stranger@example.com' });

  const admin = client(ctx.app, await login(ctx.app, 'admin@example.com'));
  const spaceId: string = (await admin.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id;

  const ownerApi = client(ctx.app, await login(ctx.app, 'owner@example.com'));
  const base = `/api/spaces/${spaceId}`;
  const create = async (payload: object) => {
    const res = await ownerApi.post(`${base}/nodes`, payload);
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as DocDto;
  };
  return {
    base,
    ownerApi,
    create,
    editorApi: client(ctx.app, await login(ctx.app, 'editor@example.com')),
    strangerApi: client(ctx.app, await login(ctx.app, 'stranger@example.com')),
  };
}

describe('document tree', () => {
  it('creates folders and docs with paths and order', async () => {
    const s = await setup();
    const folder = await s.create({ parentId: null, kind: 'folder', name: 'Оплата' });
    expect(folder).toMatchObject({ slug: 'oplata', path: 'oplata', kind: 'folder' });

    const card = await s.create({ parentId: folder.id, kind: 'doc', name: 'Оплата картой', body: '# Картой' });
    const sbp = await s.create({ parentId: folder.id, kind: 'doc', name: 'СБП' });
    expect(card.path).toBe('oplata/oplata-kartoy');
    expect(card.body).toBe('# Картой');

    const tree = (await s.ownerApi.get(`${s.base}/tree`)).json() as TreeNodeDto[];
    expect(tree.map((n) => n.path)).toEqual(['oplata', 'oplata/oplata-kartoy', 'oplata/sbp']);
  });

  it('orders the tree by name, not by creation time', async () => {
    const s = await setup();
    await s.create({ parentId: null, kind: 'doc', name: 'Zeta' });
    await s.create({ parentId: null, kind: 'folder', name: 'Beta' });
    await s.create({ parentId: null, kind: 'doc', name: 'Alpha' });
    const tree = (await s.ownerApi.get(`${s.base}/tree`)).json() as TreeNodeDto[];
    expect(tree.map((n) => n.slug)).toEqual(['alpha', 'beta', 'zeta']);
  });

  it('keeps sibling slugs unique', async () => {
    const s = await setup();
    await s.create({ parentId: null, kind: 'doc', name: 'Guide' });
    expect((await s.create({ parentId: null, kind: 'doc', name: 'Guide' })).slug).toBe('guide-2');
    const explicit = await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'X', slug: 'guide' });
    expect(explicit.statusCode).toBe(409);
  });

  it('nests only into folders', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Doc' });
    const res = await s.ownerApi.post(`${s.base}/nodes`, { parentId: doc.id, kind: 'doc', name: 'Child' });
    expect(res.statusCode).toBe(400);
  });
});

describe('editing', () => {
  it('saves a new version and keeps history', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Guide', body: 'v1' });
    const res = await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'v2' });
    expect(res.statusCode).toBe(200);
    const saved = res.json() as DocDto;
    expect(saved.body).toBe('v2');
    expect(saved.versionId).not.toBe(doc.versionId);
    expect(saved.authorName).toBe('owner');

    const versions = (await s.ownerApi.get(`${s.base}/nodes/${doc.id}/versions`)).json() as VersionDto[];
    expect(versions).toHaveLength(2);
    const first = (await s.ownerApi.get(`${s.base}/nodes/${doc.id}/versions/${doc.versionId}`)).json() as VersionDetailDto;
    expect(first.body).toBe('v1');
  });

  it('does not create a version when nothing changed', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Guide', body: 'v1' });
    const saved = (await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'v1' })).json();
    expect(saved.versionId).toBe(doc.versionId);
  });

  it('trims whitespace at the start and end of the text', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Guide', body: '\n\n  # Guide\n\ntext \n\n' });
    expect(doc.body).toBe('# Guide\n\ntext');
    const saved = (await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: '\n# Guide\n\ntext\n' })).json();
    // Only surrounding whitespace differs: no new version.
    expect(saved.versionId).toBe(doc.versionId);
  });

  it('rejects a save based on a stale version', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Guide', body: 'v1' });
    await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'mine' });
    const stale = await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'theirs' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('version_conflict');
  });

  it('renaming a folder moves the paths of its subtree', async () => {
    const s = await setup();
    const folder = await s.create({ parentId: null, kind: 'folder', name: 'Old' });
    const inner = await s.create({ parentId: folder.id, kind: 'folder', name: 'Inner' });
    await s.create({ parentId: inner.id, kind: 'doc', name: 'Leaf' });
    await s.create({ parentId: null, kind: 'doc', name: 'Old2' });

    const res = await s.ownerApi.patch(`${s.base}/nodes/${folder.id}`, { baseVersionId: folder.versionId, slug: 'new' });
    expect(res.statusCode).toBe(200);
    const tree = (await s.ownerApi.get(`${s.base}/tree`)).json() as TreeNodeDto[];
    expect(tree.map((n) => n.path).sort()).toEqual(['new', 'new/inner', 'new/inner/leaf', 'old2']);
  });

  it('moves a node with its subtree into another folder', async () => {
    const s = await setup();
    const from = await s.create({ parentId: null, kind: 'folder', name: 'From' });
    const to = await s.create({ parentId: null, kind: 'folder', name: 'To' });
    const inner = await s.create({ parentId: from.id, kind: 'folder', name: 'Inner' });
    await s.create({ parentId: inner.id, kind: 'doc', name: 'Leaf' });
    await s.create({ parentId: to.id, kind: 'doc', name: 'Inner' });

    // Name already in the target folder: 409; moving into itself or into a doc: 400.
    const move = (n: DocDto, parentId: string | null) => s.ownerApi.patch(`${s.base}/nodes/${n.id}`, { baseVersionId: n.versionId, parentId });
    expect((await move(inner, to.id)).statusCode).toBe(409);
    expect((await move(from, inner.id)).statusCode).toBe(400);
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Doc' });
    expect((await move(inner, doc.id)).statusCode).toBe(400);

    const res = await move(inner, null);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ parentId: null, path: 'inner' });
    const tree = (await s.ownerApi.get(`${s.base}/tree`)).json() as TreeNodeDto[];
    expect(tree.map((n) => n.path).sort()).toEqual(['doc', 'from', 'inner', 'inner/leaf', 'to', 'to/inner']);
  });

  it('fixes links to moved documents and their own links', async () => {
    const s = await setup();
    const auth = await s.create({ parentId: null, kind: 'folder', name: 'Auth' });
    const models = await s.create({ parentId: null, kind: 'folder', name: 'Models' });
    const user = await s.create({ parentId: auth.id, kind: 'doc', name: 'User', body: 'See [overview](../overview.md).' });
    const overview = await s.create({ parentId: null, kind: 'doc', name: 'Overview', body: '[User](./auth/user.md#fields) and [Auth](./auth/index.md)' });
    const read = async (n: DocDto) => ((await s.ownerApi.get(`${s.base}/nodes/${n.id}`)).json() as DocDto).body;

    // Moving a document: links to it and its own relative links.
    const moved = await s.ownerApi.patch(`${s.base}/nodes/${user.id}`, { baseVersionId: user.versionId, parentId: models.id });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json()).toMatchObject({ path: 'models/user', body: 'See [overview](../overview.md).' });
    expect(await read(overview)).toBe('[User](./models/user.md#fields) and [Auth](./auth/index.md)');

    // Renaming a folder: links to the folder and to documents inside it.
    const res = await s.ownerApi.patch(`${s.base}/nodes/${models.id}`, { baseVersionId: models.versionId, slug: 'entities' });
    expect(res.statusCode, res.body).toBe(200);
    expect(await read(overview)).toBe('[User](./entities/user.md#fields) and [Auth](./auth/index.md)');

    // Moving into a deeper folder rewrites the document's own links.
    const current = (await s.ownerApi.get(`${s.base}/nodes/${user.id}`)).json() as DocDto;
    await s.ownerApi.patch(`${s.base}/nodes/${user.id}`, { baseVersionId: current.versionId, parentId: auth.id });
    const inner = await s.create({ parentId: auth.id, kind: 'folder', name: 'Inner' });
    const again = (await s.ownerApi.get(`${s.base}/nodes/${user.id}`)).json() as DocDto;
    await s.ownerApi.patch(`${s.base}/nodes/${user.id}`, { baseVersionId: again.versionId, parentId: inner.id });
    expect(await read(user)).toBe('See [overview](../../overview.md).');
    expect(await read(overview)).toBe('[User](./auth/inner/user.md#fields) and [Auth](./auth/index.md)');
  });

  it('deletes a folder with its subtree', async () => {
    const s = await setup();
    const folder = await s.create({ parentId: null, kind: 'folder', name: 'Folder' });
    const leaf = await s.create({ parentId: folder.id, kind: 'doc', name: 'Leaf' });
    await s.create({ parentId: null, kind: 'doc', name: 'Keep' });

    expect((await s.ownerApi.delete(`${s.base}/nodes/${folder.id}`)).statusCode).toBe(204);
    expect((await s.ownerApi.get(`${s.base}/tree`)).json().map((n: TreeNodeDto) => n.path)).toEqual(['keep']);
    expect((await s.ownerApi.get(`${s.base}/nodes/${leaf.id}`)).statusCode).toBe(404);
  });
});

describe('access', () => {
  it('any user edits main; there are no project roles', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Guide' });
    expect((await s.strangerApi.get(`${s.base}/tree`)).statusCode).toBe(200);
    const edited = await s.strangerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'x' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((await s.editorApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'X' })).statusCode).toBe(201);
    expect((await s.editorApi.delete(`${s.base}/nodes/${doc.id}`)).statusCode).toBe(204);
    expect((await s.strangerApi.get('/api/spaces/00000000-0000-4000-8000-000000000000/tree')).statusCode).toBe(404);
  });

  it('names a node by its file name, derived from any text', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Оплата по СБП' });
    expect(doc).toMatchObject({ slug: 'oplata-po-sbp', path: 'oplata-po-sbp' });
    expect(doc).not.toHaveProperty('title');
    // Same name again gets a suffix; an explicitly set taken slug is an error.
    expect((await s.create({ parentId: null, kind: 'doc', name: 'Оплата по СБП' })).slug).toBe('oplata-po-sbp-2');
    expect((await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', slug: 'oplata-po-sbp' })).json().error).toBe('slug_taken');
    expect((await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc' })).statusCode).toBe(400);
  });
});


describe('search', () => {
  type Hit = { id: string; path: string; snippet: string };
  const search = async (api: ReturnType<typeof client>, base: string, q: string) => {
    const res = await api.get(`${base}/search?q=${encodeURIComponent(q)}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Hit[];
  };

  it('finds documents by text and name, by word prefix, with the match highlighted', async () => {
    const s = await setup();
    const folder = await s.create({ parentId: null, kind: 'folder', name: 'Billing' });
    const card = await s.create({ parentId: folder.id, kind: 'doc', name: 'Card payments', body: 'We accept refunds within 14 days.' });
    await s.create({ parentId: null, kind: 'doc', name: 'Other', body: 'Nothing relevant here.' });

    const byText = await search(s.ownerApi, s.base, 'refund');
    expect(byText.map((h) => h.path)).toEqual(['billing/card-payments']);
    expect(byText[0]!.snippet).toContain('«refunds»');

    expect((await search(s.ownerApi, s.base, 'pay')).map((h) => h.id)).toEqual([card.id]);
    expect((await search(s.ownerApi, s.base, 'billing')).map((h) => h.path)).toEqual(['billing']);
    expect(await search(s.ownerApi, s.base, 'refund unicorn')).toEqual([]);
    expect(await search(s.ownerApi, s.base, '  &|:( ')).toEqual([]);
  });

  it('follows edits and deletes', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Notes', body: 'alpha' });
    await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'omega' });
    expect(await search(s.ownerApi, s.base, 'alpha')).toEqual([]);
    expect(await search(s.ownerApi, s.base, 'omega')).toHaveLength(1);
    await s.ownerApi.delete(`${s.base}/nodes/${doc.id}`);
    expect(await search(s.ownerApi, s.base, 'omega')).toEqual([]);
  });

  it('searches a feature draft with its own edits, without touching main', async () => {
    const s = await setup();
    const doc = await s.create({ parentId: null, kind: 'doc', name: 'Spec', body: 'alpha' });
    const feature = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Rewrite' })).json() as { id: string };
    const fbase = `${s.base}/changesets/${feature.id}`;
    expect((await search(s.ownerApi, fbase, 'alpha')).map((h) => h.path)).toEqual(['spec']);

    const res = await s.ownerApi.patch(`${fbase}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'omega' });
    expect(res.statusCode, res.body).toBe(200);
    expect(await search(s.ownerApi, fbase, 'alpha')).toEqual([]);
    expect((await search(s.ownerApi, fbase, 'omega')).map((h) => h.path)).toEqual(['spec']);
    expect(await search(s.ownerApi, s.base, 'omega')).toEqual([]);
    expect(await search(s.ownerApi, s.base, 'alpha')).toHaveLength(1);
  });

  it('needs an existing project', async () => {
    const s = await setup();
    expect((await s.strangerApi.get(`${s.base}/search?q=a`)).statusCode).toBe(200);
    expect((await s.strangerApi.get('/api/spaces/00000000-0000-4000-8000-000000000000/search?q=a')).statusCode).toBe(404);
  });
});
