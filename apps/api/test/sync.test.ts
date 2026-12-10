import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DocDto, SyncResultDto, SyncStatusDto, TreeNodeDto } from '@specforge/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allProjectSyncsDone } from '../src/sync/background.js';
import { client, createUser, login, setupApp, syncProject } from './helpers.js';

// Fake GitLab: one project 42 with a main branch and commit history (file snapshots).
const PROJECT = 42;
type Commit = { parent: string | null; files: Map<string, string> };
const commits = new Map<string, Commit>();
let head: string | null = null;
// Commits created via the API, as GitLab received them.
let pushed: { message: string; author_email: string; actions: { action: string; file_path: string; previous_path?: string }[] }[] = [];

function push(change: Record<string, string | null>) {
  const files = new Map(head ? commits.get(head)!.files : []);
  for (const [file, content] of Object.entries(change)) {
    if (content === null) files.delete(file);
    else files.set(file, content);
  }
  const sha = createHash('sha1').update(`${commits.size}`).digest('hex');
  commits.set(sha, { parent: head, files });
  head = sha;
  return sha;
}

let gitlab: Server;
let gitlabUrl = '';
beforeAll(async () => {
  gitlab = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const q = (k: string) => url.searchParams.get(k)!;
    const json = (body: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers['private-token'] !== 'tok') return json({ message: '401 Unauthorized' }, 401);
    const repo = `/api/v4/projects/${PROJECT}/repository`;
    if (req.method === 'POST' && url.pathname === `${repo}/commits`) {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw);
        const files = new Map(head ? commits.get(head)!.files : []);
        const change: Record<string, string | null> = {};
        // Like GitLab: create only for new files, other actions only for existing ones.
        for (const a of body.actions) {
          const exists = (f: string) => (f in change ? change[f] !== null : files.has(f));
          if (a.action === 'create' ? exists(a.file_path) : !exists(a.previous_path ?? a.file_path)) {
            return json({ message: `A file ${a.file_path} conflicts (${a.action})` }, 400);
          }
          if (a.action === 'move') change[a.previous_path] = null;
          change[a.file_path] = a.action === 'delete' ? null : a.content;
        }
        pushed.push(body);
        const id = push(change);
        json({ id, web_url: `${gitlabUrl}/commit/${id}` }, 201);
      });
      return;
    }
    const p = url.pathname;
    if (p === '/api/v4/user') return json({ id: 1, username: 'owner', name: 'Owner', web_url: `${gitlabUrl}/owner` });
    if (p === `/api/v4/projects/${PROJECT}`) return json({ id: PROJECT });
    // Branch list: the fake has just one.
    if (p === `${repo}/branches`) return json(head ? [{ name: 'main', commit: { id: head } }] : []);
    if (p === `${repo}/branches/main`) return head ? json({ commit: { id: head } }) : json({ message: '404 Branch Not Found' }, 404);
    if (p === `${repo}/tree`) {
      const files = [...commits.get(q('ref'))!.files.keys()].sort();
      const page = Number(q('page'));
      const size = Number(q('per_page'));
      res.setHeader('x-next-page', page * size < files.length ? String(page + 1) : '');
      return json(files.slice((page - 1) * size, page * size).map((path) => ({ path, type: 'blob' })));
    }
    const raw = p.match(new RegExp(`^${repo}/files/(.+)/raw$`));
    if (raw) {
      const content = commits.get(q('ref'))?.files.get(decodeURIComponent(raw[1]!));
      return content === undefined ? json({ message: '404 File Not Found' }, 404) : res.writeHead(200).end(content);
    }
    if (p === `${repo}/compare`) {
      const list: string[] = [];
      for (let sha: string | null = q('to'); sha && sha !== q('from'); sha = commits.get(sha)!.parent) list.push(sha);
      const before = commits.get(q('from'))!.files;
      const after = commits.get(q('to'))!.files;
      const diffs = [...new Set([...before.keys(), ...after.keys()])]
        .filter((f) => before.get(f) !== after.get(f))
        .map((f) => ({ old_path: f, new_path: f, new_file: !before.has(f), deleted_file: !after.has(f), renamed_file: false }));
      return json({ commits: list.map((id) => ({ id })), diffs });
    }
    json({ message: '404 Not Found' }, 404);
  });
  await new Promise<void>((resolve) => gitlab.listen(0, '127.0.0.1', resolve));
  gitlabUrl = `http://127.0.0.1:${(gitlab.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => gitlab.close(() => resolve())));

const ctx = setupApp();

beforeEach(() => {
  commits.clear();
  head = null;
  pushed = [];
});

async function setup() {
  await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  await createUser(ctx.db, { email: 'owner@example.com' });
  await createUser(ctx.db, { email: 'reader@example.com' });
  const admin = client(ctx.app, await login(ctx.app, 'admin@example.com'));
  const spaceId: string = (await admin.post('/api/spaces', { name: 'Payments', slug: 'payments' })).json().id;
  const ownerApi = client(ctx.app, await login(ctx.app, 'owner@example.com'));
  await ownerApi.patch(`/api/spaces/${spaceId}`, { gitHostUrl: gitlabUrl, gitlabProjectId: PROJECT });
  expect((await ownerApi.put(`/api/spaces/${spaceId}/git-token`, { token: 'tok' })).statusCode).toBe(200);
  const base = `/api/spaces/${spaceId}`;
  return {
    base,
    admin,
    ownerApi,
    readerApi: client(ctx.app, await login(ctx.app, 'reader@example.com')),
    sync: async () => {
      const res = await syncProject(ownerApi, base);
      expect(res.error, JSON.stringify(res)).toBeUndefined();
      return res as SyncResultDto;
    },
    status: async () => (await ownerApi.get(`${base}/sync`)).json() as SyncStatusDto,
    tree: async () => (await ownerApi.get(`${base}/tree`)).json() as TreeNodeDto[],
    doc: async (id: string) => (await ownerApi.get(`${base}/nodes/${id}`)).json() as DocDto,
  };
}

const byPath = (tree: TreeNodeDto[]) => Object.fromEntries(tree.map((n) => [n.path, n]));

const files = () => commits.get(head!)!.files;

describe('project sync', () => {
  it('imports the branch on the first sync, then pushes main-only docs as plain files', async () => {
    const s = await setup();
    push({
      'pay/index.md': '',
      'pay/card.md': '# Card payments\n\nVisa and MC.\n',
      'pay/sbp/qr.md': 'Scan it.\n',
      'README.md': '# Repo\n',
      'pay/_assets/logo.png': 'png',
    });
    const local = await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Local notes', body: 'only in main' });
    expect(local.statusCode, local.body).toBe(201);
    expect((await s.status()).incomingCommits).toBeNull();

    const result = await s.sync();
    expect(result.imported.sort()).toEqual(['pay/card.md', 'pay/index.md', 'pay/sbp/qr.md']);
    expect(result).toMatchObject({ commitSha: head, commitUrl: `${gitlabUrl}/commit/${head}`, conflicts: [], skipped: [] });

    // New nodes are named after the file.
    const tree = byPath(await s.tree());
    expect(Object.keys(tree).sort()).toEqual(['local-notes', 'pay', 'pay/card', 'pay/sbp', 'pay/sbp/qr']);
    expect(tree.pay).toMatchObject({ kind: 'folder', slug: 'pay' });
    expect(tree['pay/card']!.slug).toBe('card');
    expect((await s.doc(tree['pay/sbp/qr']!.id)).body).toBe('Scan it.');

    // Only files missing from git were pushed, without front-matter; other files stay.
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.author_email).toBe('owner@example.com');
    expect(pushed[0]!.actions.map((a) => [a.action, a.file_path])).toEqual([
      ['create', 'local-notes.md'],
      ['create', 'pay/sbp/index.md'],
    ]);
    expect(files().get('local-notes.md')).toBe('only in main\n');
    expect(files().get('pay/card.md')).toBe('# Card payments\n\nVisa and MC.\n');
    expect(files().get('README.md')).toBe('# Repo\n');

    expect(await s.status()).toMatchObject({ lastSyncedSha: head, pendingChanges: 0, incomingCommits: 0 });
    // Re-syncing without changes commits nothing.
    expect((await s.sync()).pushed).toBe(0);
    expect(pushed).toHaveLength(1);
  });

  it('pushes main edits: update, folder rename as moves, delete', async () => {
    const s = await setup();
    const pay = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'folder', name: 'Pay' })).json() as DocDto;
    const card = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: pay.id, kind: 'doc', name: 'Card', body: 'v1' })).json() as DocDto;
    const old = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Old', body: 'old' })).json() as DocDto;
    // Empty repo: the first commit creates the branch.
    expect((await s.sync()).pushed).toBe(3);
    expect([...files().keys()].sort()).toEqual(['old.md', 'pay/card.md', 'pay/index.md']);

    const v2 = (await s.ownerApi.patch(`${s.base}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'v2' })).json() as DocDto;
    await s.ownerApi.patch(`${s.base}/nodes/${pay.id}`, { baseVersionId: pay.versionId, slug: 'payments' });
    await s.ownerApi.delete(`${s.base}/nodes/${old.id}`);
    expect((await s.status()).pendingChanges).toBe(3);

    const result = await s.sync();
    expect(pushed.at(-1)!.actions.map((a) => [a.action, a.previous_path ?? '', a.file_path])).toEqual([
      ['delete', '', 'old.md'],
      ['move', 'pay/card.md', 'payments/card.md'],
      ['move', 'pay/index.md', 'payments/index.md'],
    ]);
    expect(result.pushed).toBe(3);
    expect(files().get('payments/card.md')).toBe('v2\n');

    // Saving without changes creates no version, and no commit.
    await s.ownerApi.patch(`${s.base}/nodes/${card.id}`, { baseVersionId: v2.versionId, body: 'v2' });
    const commits = pushed.length;
    expect((await s.sync()).pushed).toBe(0);
    expect(pushed).toHaveLength(commits);
  });

  it('applies new commits from git by file path: edits, new files and deletions', async () => {
    const s = await setup();
    push({ 'pay/index.md': '', 'pay/card.md': '# Card\n', 'old.md': '# Old\n' });
    await s.sync();
    const card = byPath(await s.tree())['pay/card']!;

    push({ 'pay/card.md': 'Updated in git.\n', 'old.md': null, 'pay/new.md': '# New\n' });
    expect((await s.status()).incomingCommits).toBe(1);
    const result = await s.sync();
    expect(result).toMatchObject({ imported: ['pay/card.md', 'pay/new.md'], deleted: ['old.md'], conflicts: [] });
    // Same node by path: text comes from git.
    expect((await s.doc(card.id)).body).toBe('Updated in git.');
    expect(Object.keys(byPath(await s.tree())).sort()).toEqual(['pay', 'pay/card', 'pay/new']);
  });

  it('keeps edits made in main when git changed the same file and pushes them', async () => {
    const s = await setup();
    push({ 'card.md': '# Card\n\nv1\n', 'sbp.md': '# SBP\n' });
    await s.sync();
    const card = byPath(await s.tree()).card!;
    const sbpId = byPath(await s.tree()).sbp!.id;

    const edited = await s.ownerApi.patch(`${s.base}/nodes/${card.id}`, { baseVersionId: card.versionId, body: 'local' });
    expect(edited.statusCode, edited.body).toBe(200);

    push({ 'card.md': '# Card\n\nfrom git\n', 'sbp.md': '# SBP\n\nv2\n' });
    const result = await s.sync();
    expect(result).toMatchObject({ conflicts: ['card.md'], imported: ['sbp.md'], skipped: [] });
    expect((await s.doc(card.id)).body).toBe('local');
    expect(byPath(await s.tree()).sbp!.id).toBe(sbpId);
    // The DB wins: its version went to the branch.
    expect(files().get('card.md')).toBe('local\n');
    expect((await s.status()).pendingChanges).toBe(0);
  });

  it('runs in the background and reports the outcome in the status', async () => {
    const s = await setup();
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Note', body: 'n' });
    expect((await s.ownerApi.post(`${s.base}/sync`)).json()).toMatchObject({ syncing: true, lastResult: null, lastError: null });
    await allProjectSyncsDone();
    expect(await s.status()).toMatchObject({ syncing: false, pendingChanges: 0, lastError: null, lastResult: { pushed: 1 } });
  });

  it('requires a GitLab project and a project token; any user syncs', async () => {
    const s = await setup();
    expect((await s.readerApi.get(`${s.base}/sync`)).json()).toMatchObject({ connected: true, incomingCommits: 0 });
    // No roles, and the token is per project: any user syncs and is the commit author.
    await s.readerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Note', body: 'by reader' });
    expect((await syncProject(s.readerApi, s.base)).error).toBeUndefined();
    expect(pushed.at(-1)!.author_email).toBe('reader@example.com');

    await s.ownerApi.delete(`${s.base}/git-token`);
    expect((await s.status()).connected).toBe(false);
    expect((await s.ownerApi.post(`${s.base}/sync`)).json().error).toBe('git_token_missing');
    await s.ownerApi.patch(s.base, { gitlabProjectId: null });
    expect((await s.ownerApi.post(`${s.base}/sync`)).json().error).toBe('gitlab_project_missing');
  });

  it('does nothing with git for a project without git integration', async () => {
    const s = await setup();
    // Switching to none drops the hosting token and the sync point.
    expect((await s.ownerApi.patch(s.base, { gitProvider: 'none' })).json()).toMatchObject({ gitProvider: 'none', gitHostUrl: null });
    expect((await s.ownerApi.get(`${s.base}/git-token`)).json().connection).toBeNull();
    expect(await s.status()).toMatchObject({ provider: 'none', configured: false, connected: false, lastSyncedSha: null });
    expect((await s.ownerApi.post(`${s.base}/sync`)).json().error).toBe('git_disabled');
    expect((await s.ownerApi.put(`${s.base}/git-token`, { token: 'tok' })).json().error).toBe('token_not_needed');

    // Docs still work: they live only in Specforge.
    expect((await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Note', body: 'text' })).statusCode).toBe(201);
    expect(pushed).toHaveLength(0);
  });
});
