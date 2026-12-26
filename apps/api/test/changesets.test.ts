import type { ChangesetDetailDto, ChangesetDto, DocDto, FeatureEventDto, FileDiffDto, TreeNodeDto, VersionDto } from '@specforge/shared';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { changeset, node, nodeVersion } from '../src/db/schema.js';
import { client, createUser, login, setupApp } from './helpers.js';

const ctx = setupApp();

async function setup() {
  await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  await createUser(ctx.db, { email: 'owner@example.com' });
  await createUser(ctx.db, { email: 'editor@example.com' });
  await createUser(ctx.db, { email: 'reader@example.com' });

  const admin = client(ctx.app, await login(ctx.app, 'admin@example.com'));
  const spaceId: string = (await admin.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id;

  const ownerApi = client(ctx.app, await login(ctx.app, 'owner@example.com'));
  const editorApi = client(ctx.app, await login(ctx.app, 'editor@example.com'));
  const base = `/api/spaces/${spaceId}`;
  const createMain = async (payload: object) => {
    const res = await ownerApi.post(`${base}/nodes`, payload);
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as DocDto;
  };
  const newFeature = async (title = 'Оплата по СБП') => {
    const res = await editorApi.post(`${base}/changesets`, { title });
    expect(res.statusCode, res.body).toBe(201);
    const cs = res.json() as ChangesetDto;
    return { cs, url: `${base}/changesets/${cs.id}` };
  };
  return {
    base,
    adminApi: admin,
    ownerApi,
    editorApi,
    readerApi: client(ctx.app, await login(ctx.app, 'reader@example.com')),
    createMain,
    newFeature,
  };
}

const paths = (tree: TreeNodeDto[]) => tree.map((n) => n.path).sort();

describe('features', () => {
  it('creates and lists features', async () => {
    const s = await setup();
    const { cs } = await s.newFeature();
    expect(cs).toMatchObject({ title: 'Оплата по СБП', status: 'draft', authorName: 'editor', changeCount: 0 });

    const list = (await s.readerApi.get(`${s.base}/changesets`)).json() as ChangesetDto[];
    expect(list.map((c) => c.id)).toEqual([cs.id]);
    // No roles: any user creates a feature.
    expect((await s.readerApi.post(`${s.base}/changesets`, { title: 'X' })).statusCode).toBe(201);
    expect((await s.editorApi.post(`${s.base}/changesets`, { title: ' ' })).statusCode).toBe(400);
  });

  it('starts from main and edits copy-on-write without touching main', async () => {
    const s = await setup();
    const folder = await s.createMain({ parentId: null, kind: 'folder', name: 'Pay' });
    const card = await s.createMain({ parentId: folder.id, kind: 'doc', name: 'Card', body: 'main v1' });
    const { url } = await s.newFeature();

    expect(paths((await s.editorApi.get(`${url}/tree`)).json())).toEqual(['pay', 'pay/card']);

    // An edit in a feature is visible only in the feature.
    const edited = await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'feature v2', slug: 'cards' });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ body: 'feature v2', path: 'pay/cards' });
    expect((await s.editorApi.get(`${s.base}/nodes/${card.id}`)).json()).toMatchObject({ body: 'main v1', path: 'pay/card' });

    // A new node in a feature does not appear in main.
    const created = await s.editorApi.post(`${url}/nodes`, { parentId: folder.id, kind: 'doc', name: 'SBP' });
    expect(created.statusCode, created.body).toBe(201);
    const sbp = created.json() as DocDto;
    expect((await s.editorApi.get(`${s.base}/nodes/${sbp.id}`)).statusCode).toBe(404);
    expect(paths((await s.editorApi.get(`${url}/tree`)).json())).toEqual(['pay', 'pay/cards', 'pay/sbp']);

    // An edit to main after the feature starts does not reach the feature.
    await s.ownerApi.patch(`${s.base}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'main v2' });
    expect((await s.editorApi.get(`${url}/nodes/${card.id}`)).json()).toMatchObject({ body: 'feature v2' });

    const detail = (await s.editorApi.get(url)).json() as ChangesetDetailDto;
    expect(detail.changeCount).toBe(2);
    expect(detail.changes.map((c) => [c.op, c.path])).toEqual([
      ['update', 'pay/cards'],
      ['create', 'pay/sbp'],
    ]);
  });

  it('keeps one change per node and checks the base version', async () => {
    const s = await setup();
    const doc = await s.createMain({ parentId: null, kind: 'doc', name: 'Guide', body: 'v1' });
    const { url } = await s.newFeature();
    const v2 = (await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'v2' })).json() as DocDto;
    const stale = await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'v3' });
    expect(stale.statusCode).toBe(409);
    expect((await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: v2.versionId, body: 'v3' })).statusCode).toBe(200);
    expect(((await s.editorApi.get(url)).json() as ChangesetDetailDto).changes).toHaveLength(1);

    // Feature history is its versions plus main's before it started; feature versions don't enter main's history.
    const featureHistory = (await s.editorApi.get(`${url}/nodes/${doc.id}/versions`)).json() as VersionDto[];
    expect(featureHistory).toHaveLength(3);
    const mainHistory = (await s.editorApi.get(`${s.base}/nodes/${doc.id}/versions`)).json() as VersionDto[];
    expect(mainHistory.map((v) => v.id)).toEqual([doc.versionId]);
  });

  it('fixes links in the feature when a document moves there', async () => {
    const s = await setup();
    const folder = await s.createMain({ parentId: null, kind: 'folder', name: 'Pay' });
    const card = await s.createMain({ parentId: folder.id, kind: 'doc', name: 'Card' });
    const overview = await s.createMain({ parentId: null, kind: 'doc', name: 'Overview', body: '[Card](./pay/card.md)' });
    const { url } = await s.newFeature();

    const res = await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, parentId: null });
    expect(res.statusCode, res.body).toBe(200);
    expect((await s.editorApi.get(`${url}/nodes/${overview.id}`)).json()).toMatchObject({ body: '[Card](./card.md)' });
    // main is untouched until the feature is merged.
    expect((await s.ownerApi.get(`${s.base}/nodes/${overview.id}`)).json()).toMatchObject({ body: '[Card](./pay/card.md)' });
  });

  it('deletes nodes inside the feature only', async () => {
    const s = await setup();
    const folder = await s.createMain({ parentId: null, kind: 'folder', name: 'Pay' });
    await s.createMain({ parentId: folder.id, kind: 'doc', name: 'Card' });
    const { url } = await s.newFeature();
    const draft = (await s.editorApi.post(`${url}/nodes`, { parentId: folder.id, kind: 'doc', name: 'Draft' })).json() as DocDto;

    expect((await s.editorApi.delete(`${url}/nodes/${folder.id}`)).statusCode).toBe(204);
    expect((await s.editorApi.get(`${url}/tree`)).json()).toEqual([]);
    expect(paths((await s.editorApi.get(`${s.base}/tree`)).json())).toEqual(['pay', 'pay/card']);

    // A node created and then deleted in a feature drops out of the changes.
    const detail = (await s.editorApi.get(url)).json() as ChangesetDetailDto;
    expect(detail.changes.map((c) => [c.op, c.path])).toEqual([
      ['delete', 'pay'],
      ['delete', 'pay/card'],
    ]);
    expect(detail.changes.some((c) => c.nodeId === draft.id)).toBe(false);
  });

  it('moves nodes inside the feature only', async () => {
    const s = await setup();
    const from = await s.createMain({ parentId: null, kind: 'folder', name: 'From' });
    const to = await s.createMain({ parentId: null, kind: 'folder', name: 'To' });
    const card = await s.createMain({ parentId: from.id, kind: 'doc', name: 'Card' });
    const { url } = await s.newFeature();

    const res = await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, parentId: to.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(paths((await s.editorApi.get(`${url}/tree`)).json())).toEqual(['from', 'to', 'to/card']);
    expect(paths((await s.editorApi.get(`${s.base}/tree`)).json())).toEqual(['from', 'from/card', 'to']);
    expect((await s.editorApi.patch(`${url}/nodes/${from.id}`, { baseVersionId: from.versionId, parentId: from.id })).statusCode).toBe(400);
  });

  it('orders the feature tree by name, not by creation time', async () => {
    const s = await setup();
    await s.createMain({ parentId: null, kind: 'doc', name: 'Zeta' });
    const { url } = await s.newFeature();
    await s.editorApi.post(`${url}/nodes`, { parentId: null, kind: 'folder', name: 'Beta' });
    await s.editorApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Alpha' });
    expect(paths((await s.editorApi.get(`${url}/tree`)).json())).toEqual(['alpha', 'beta', 'zeta']);
  });

  it('keeps sibling slugs unique within the feature', async () => {
    const s = await setup();
    await s.createMain({ parentId: null, kind: 'doc', name: 'Guide' });
    const { url } = await s.newFeature();
    expect((await s.editorApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Guide' })).json()).toMatchObject({ slug: 'guide-2' });
    expect((await s.editorApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'X', slug: 'guide' })).statusCode).toBe(409);
  });

  it('lets any user edit a feature, and hides features of other projects', async () => {
    const s = await setup();
    const doc = await s.createMain({ parentId: null, kind: 'doc', name: 'Guide' });
    const { url } = await s.newFeature();
    expect((await s.readerApi.get(`${url}/tree`)).statusCode).toBe(200);
    expect((await s.readerApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'x' })).statusCode).toBe(200);

    const other = (await s.adminApi.post('/api/spaces', { name: 'Other', slug: 'other' })).json();
    expect((await s.adminApi.get(url.replace(s.base, `/api/spaces/${other.id}`))).statusCode).toBe(404);
  });

  it('deletes a draft feature with its edits, leaving main untouched', async () => {
    const s = await setup();
    const card = await s.createMain({ parentId: null, kind: 'doc', name: 'Card', body: 'main v1' });
    const { cs, url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'feature v2' });
    const sbp = (await s.editorApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'SBP' })).json() as DocDto;

    expect((await s.editorApi.delete(url)).statusCode).toBe(204);

    expect((await s.editorApi.get(url)).statusCode).toBe(404);
    expect((await s.editorApi.get(`${s.base}/changesets`)).json()).toEqual([]);
    expect((await s.editorApi.get(`${s.base}/nodes/${card.id}`)).json()).toMatchObject({ body: 'main v1' });
    expect(paths((await s.editorApi.get(`${s.base}/tree`)).json())).toEqual(['card']);
    // A node created only in the draft and the draft's versions are deleted entirely.
    expect(await ctx.db.select().from(node).where(eq(node.id, sbp.id))).toEqual([]);
    expect(await ctx.db.select().from(nodeVersion).where(eq(nodeVersion.changesetId, cs.id))).toEqual([]);
  });

  it('lets any user delete a feature in any status', async () => {
    const s = await setup();
    const ownersDraft = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Owner' })).json() as ChangesetDto;
    const ownersUrl = `${s.base}/changesets/${ownersDraft.id}`;
    // Any user can delete someone else's draft.
    expect((await s.editorApi.delete(ownersUrl)).statusCode).toBe(204);

    const { cs, url } = await s.newFeature();
    await ctx.db.update(changeset).set({ status: 'in_progress' }).where(eq(changeset.id, cs.id));
    expect((await s.ownerApi.delete(url)).statusCode).toBe(204);
  });

  it('changes status and owner of a feature', async () => {
    const s = await setup();
    const { cs, url } = await s.newFeature();
    const owner = (await s.ownerApi.get('/api/me')).json().user.id as string;
    const reader = (await s.readerApi.get('/api/me')).json().user.id as string;

    expect((await s.editorApi.patch(url, { status: 'done' })).statusCode).toBe(400);

    const reviewed = await s.editorApi.patch(url, { status: 'in_progress' });
    expect(reviewed.statusCode, reviewed.body).toBe(200);
    expect(reviewed.json()).toMatchObject({ status: 'in_progress', authorName: 'editor' });

    // The owner can be any active user, but not a made-up one.
    expect((await s.editorApi.patch(url, { authorId: '00000000-0000-4000-8000-000000000000' })).json().error).toBe('invalid_owner');
    expect((await s.editorApi.patch(url, { authorId: reader })).json()).toMatchObject({ authorName: 'reader' });
    expect((await s.editorApi.patch(url, { authorId: owner })).json()).toMatchObject({ authorId: owner, authorName: 'owner' });

    // After handing over the feature, the former author can still manage it: no roles.
    // No going back in status: only Draft → In progress.
    expect((await s.editorApi.patch(url, { status: 'draft' })).json().error).toBe('status_order');

    await ctx.db.update(changeset).set({ status: 'done' }).where(eq(changeset.id, cs.id));
    expect((await s.ownerApi.patch(url, { status: 'draft' })).statusCode).toBe(409);
  });

  it('stores a markdown description', async () => {
    const s = await setup();
    const { cs, url } = await s.newFeature();
    expect(cs.description).toBe('');

    const text = '## Goal\n\nPay by **SBP** QR code.';
    expect((await s.editorApi.patch(url, { description: text })).json()).toMatchObject({ description: text, status: 'draft' });
    expect(((await s.readerApi.get(url)).json() as ChangesetDetailDto).description).toBe(text);
  });

  it('shows the feature diff as repository files', async () => {
    const s = await setup();
    const folder = await s.createMain({ parentId: null, kind: 'folder', name: 'Pay' });
    const card = await s.createMain({ parentId: folder.id, kind: 'doc', name: 'Card', body: 'line 1\nline 2' });
    const old = await s.createMain({ parentId: null, kind: 'doc', name: 'Old', body: 'bye' });
    const { url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'line 1\nline two', slug: 'cards' });
    const sbp = (await s.editorApi.post(`${url}/nodes`, { parentId: folder.id, kind: 'doc', name: 'SBP', body: 'QR' })).json() as DocDto;
    await s.editorApi.delete(`${url}/nodes/${old.id}`);

    const diff = (await s.readerApi.get(`${url}/diff`)).json() as FileDiffDto[];
    expect(diff.map((d) => [d.op, d.oldFile, d.newFile])).toEqual([
      ['delete', 'old.md', null],
      ['update', 'pay/card.md', 'pay/cards.md'],
      ['create', null, 'pay/sbp.md'],
    ]);
    const update = diff[1]!;
    expect(update.oldText).toBe('line 1\nline 2\n');
    expect(update.newText).toBe('line 1\nline two\n');
    expect(diff[2]).toMatchObject({ nodeId: sbp.id, oldText: '', newFile: 'pay/sbp.md' });
    expect(diff[0]!.newText).toBe('');
  });

  it('merges a feature into main', async () => {
    const s = await setup();
    const folder = await s.createMain({ parentId: null, kind: 'folder', name: 'Pay' });
    const card = await s.createMain({ parentId: folder.id, kind: 'doc', name: 'Card', body: 'v1' });
    const old = await s.createMain({ parentId: null, kind: 'doc', name: 'Old' });
    const { url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'v2', slug: 'cards' });
    const sbp = (await s.editorApi.post(`${url}/nodes`, { parentId: folder.id, kind: 'doc', name: 'SBP', body: 'QR' })).json() as DocDto;
    await s.editorApi.delete(`${url}/nodes/${old.id}`);

    // No roles: any user can merge.
    const res = await s.readerApi.post(`${url}/merge`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('done');

    expect(paths((await s.ownerApi.get(`${s.base}/tree`)).json())).toEqual(['pay', 'pay/cards', 'pay/sbp']);
    expect((await s.ownerApi.get(`${s.base}/nodes/${card.id}`)).json()).toMatchObject({ body: 'v2', path: 'pay/cards' });
    expect((await s.ownerApi.get(`${s.base}/nodes/${sbp.id}`)).json()).toMatchObject({ body: 'QR' });
    // The merged version shows up in main's history.
    const history = (await s.ownerApi.get(`${s.base}/nodes/${card.id}/versions`)).json() as VersionDto[];
    expect(history).toHaveLength(2);

    expect((await s.ownerApi.post(`${url}/merge`)).json().error).toBe('feature_closed');
    expect((await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'x' })).statusCode).toBe(409);

    const second = await s.newFeature('Second');
    expect((await s.adminApi.post(`${second.url}/merge`)).statusCode).toBe(200);
  });

  it('merges edits of the same document made in main and in the feature', async () => {
    const s = await setup();
    const doc = await s.createMain({ parentId: null, kind: 'doc', name: 'Guide', body: 'a\nb\nc\nd\ne' });
    const { url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nb\nc\nd\nE', slug: 'guide-2' });
    await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'A\nb\nc\nd\ne' });

    expect((await s.ownerApi.post(`${url}/merge`)).statusCode).toBe(200);
    expect((await s.ownerApi.get(`${s.base}/nodes/${doc.id}`)).json()).toMatchObject({ slug: 'guide-2', body: 'A\nb\nc\nd\nE' });
  });

  it('refuses to merge conflicting edits and changes nothing', async () => {
    const s = await setup();
    const doc = await s.createMain({ parentId: null, kind: 'doc', name: 'Guide', body: 'a\nb\nc' });
    const gone = await s.createMain({ parentId: null, kind: 'doc', name: 'Gone', body: 'x' });
    const { url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nfeature\nc' });
    await s.editorApi.patch(`${url}/nodes/${gone.id}`, { baseVersionId: gone.versionId, body: 'y' });
    const created = await s.editorApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'New' });
    expect(created.statusCode).toBe(201);

    const inMain = await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nmain\nc' });
    await s.ownerApi.delete(`${s.base}/nodes/${gone.id}`);

    const res = await s.ownerApi.post(`${url}/merge`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: 'merge_conflict',
      conflicts: [
        { file: 'guide.md', reason: 'Changed in both main and the feature: text (1 place)', nodeId: doc.id, mainText: 'a\nmain\nc', featureText: 'a\nfeature\nc' },
        { file: 'gone.md', reason: 'Changed in the feature but deleted in main', nodeId: gone.id },
      ],
    });
    // Nothing was applied, the feature stays open.
    expect(paths((await s.ownerApi.get(`${s.base}/tree`)).json())).toEqual(['guide']);
    expect((await s.ownerApi.get(`${s.base}/nodes/${doc.id}`)).json().versionId).toBe(inMain.json().versionId);
    expect((await s.ownerApi.get(url)).json().status).toBe('draft');
  });

  it('merges conflicting edits with the chosen resolutions', async () => {
    const s = await setup();
    const doc = await s.createMain({ parentId: null, kind: 'doc', name: 'Guide', body: 'a\nb\nc' });
    const { url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nfeature\nc' });
    await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nmain\nc' });

    expect((await s.ownerApi.post(`${url}/merge`, { resolutions: { [doc.id]: { text: 'a\nboth\nc' } } })).statusCode).toBe(200);
    expect((await s.ownerApi.get(`${s.base}/nodes/${doc.id}`)).json().body).toBe('a\nboth\nc');
  });

  it('updates a feature from main', async () => {
    const s = await setup();
    const doc = await s.createMain({ parentId: null, kind: 'doc', name: 'Guide', body: 'a\nb\nc\nd\ne' });
    const same = await s.createMain({ parentId: null, kind: 'doc', name: 'Same', body: 'x' });
    const { url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nb\nc\nd\nE' });
    await s.editorApi.patch(`${url}/nodes/${same.id}`, { baseVersionId: same.versionId, body: 'y' });

    // After the feature starts, main gets: a new doc, an edit to the same doc elsewhere, and the same edit as in the feature.
    const added = await s.createMain({ parentId: null, kind: 'doc', name: 'Stock', body: 'new' });
    const mainEdit = (await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'A\nb\nc\nd\ne' })).json() as DocDto;
    await s.ownerApi.patch(`${s.base}/nodes/${same.id}`, { baseVersionId: same.versionId, body: 'y' });
    expect(((await s.editorApi.get(url)).json() as ChangesetDetailDto).mainChanges).toBe(3);
    expect((await s.editorApi.get(`${url}/nodes/${added.id}`)).statusCode).toBe(404);

    const res = await s.editorApi.post(`${url}/rebase`);
    expect(res.statusCode, res.body).toBe(200);

    const detail = (await s.editorApi.get(url)).json() as ChangesetDetailDto;
    expect(detail.mainChanges).toBe(0);
    // The identical edit is already in main, so the feature no longer has it.
    expect(detail.changes.map((c) => [c.op, c.path])).toEqual([['update', 'guide']]);
    expect((await s.editorApi.get(`${url}/nodes/${added.id}`)).json()).toMatchObject({ body: 'new' });
    expect((await s.editorApi.get(`${url}/nodes/${doc.id}`)).json()).toMatchObject({ body: 'A\nb\nc\nd\nE' });
    // main is unchanged.
    expect((await s.ownerApi.get(`${s.base}/nodes/${doc.id}`)).json().versionId).toBe(mainEdit.versionId);

    // After that the feature merges without conflict.
    expect((await s.ownerApi.post(`${url}/merge`)).statusCode).toBe(200);
    expect((await s.ownerApi.get(`${s.base}/nodes/${doc.id}`)).json().body).toBe('A\nb\nc\nd\nE');
  });

  it('does not update a feature that conflicts with main', async () => {
    const s = await setup();
    const doc = await s.createMain({ parentId: null, kind: 'doc', name: 'Guide', body: 'a\nb\nc' });
    const { url } = await s.newFeature();
    await s.editorApi.patch(`${url}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nfeature\nc' });
    await s.ownerApi.patch(`${s.base}/nodes/${doc.id}`, { baseVersionId: doc.versionId, body: 'a\nmain\nc' });
    await s.createMain({ parentId: null, kind: 'doc', name: 'Other' });

    const res = await s.editorApi.post(`${url}/rebase`);
    expect(res.statusCode).toBe(409);
    expect(res.json().conflicts).toMatchObject([{ file: 'guide.md', reason: 'Changed in both main and the feature: text (1 place)', nodeId: doc.id }]);
    const detail = (await s.editorApi.get(url)).json() as ChangesetDetailDto;
    expect(detail.mainChanges).toBe(2);
    expect((await s.editorApi.get(`${url}/nodes/${doc.id}`)).json().body).toBe('a\nfeature\nc');
  });

  it('records the feature history: documents, settings, update from main and merge', async () => {
    const s = await setup();
    const card = await s.createMain({ parentId: null, kind: 'doc', name: 'Card', body: 'v1' });
    const old = await s.createMain({ parentId: null, kind: 'doc', name: 'Old' });
    const { url } = await s.newFeature();
    const edited = (await s.editorApi.patch(`${url}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'v2', slug: 'cards' })).json() as DocDto;
    const sbp = (await s.readerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'SBP' })).json() as DocDto;
    await s.editorApi.delete(`${url}/nodes/${old.id}`);
    const reader = (await s.readerApi.get('/api/me')).json().user.id as string;
    // Description is unchanged, so it's not in history; status and owner are.
    await s.editorApi.patch(url, { status: 'in_progress', authorId: reader, description: '' });
    await s.createMain({ parentId: null, kind: 'doc', name: 'Stock' });
    expect((await s.editorApi.post(`${url}/rebase`)).statusCode).toBe(200);
    expect((await s.ownerApi.post(`${url}/merge`)).statusCode).toBe(200);

    const history = ((await s.readerApi.get(`${url}/history`)).json() as FeatureEventDto[]).reverse();
    const short = history.map((e) => [e.kind, e.actorName, e.path ?? e.count ?? e.to]);
    expect(short.slice(0, 4)).toEqual([
      ['created', 'editor', null],
      ['doc_updated', 'editor', 'cards'],
      ['doc_created', 'reader', 'sbp'],
      ['doc_deleted', 'editor', 'old'],
    ]);
    expect(short.slice(4, 6).sort()).toEqual([
      ['owner_changed', 'editor', 'reader'],
      ['status_changed', 'editor', 'in_progress'],
    ]);
    expect(short.slice(6)).toEqual([
      ['rebased', 'editor', 1],
      ['merged', 'owner', 3],
    ]);
    // A doc change refers to its version.
    expect(history[1]).toMatchObject({ nodeId: card.id, versionId: edited.versionId, path: 'cards' });
    expect(history[2]).toMatchObject({ nodeId: sbp.id, versionId: sbp.versionId });
    expect(history.find((e) => e.kind === 'status_changed')).toMatchObject({ from: 'draft', to: 'in_progress' });
  });
});

