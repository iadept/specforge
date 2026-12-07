import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DocDto, GitTokenStatusDto, SyncResultDto, SyncStatusDto, TreeNodeDto } from '@specforge/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { client, createUser, login, setupApp } from './helpers.js';

// Fake GitHub: repo acme/docs with a main branch. Commits and trees are file snapshots.
const REPO = 'acme/docs';
const sha = (s: string) => createHash('sha1').update(s).digest('hex');
type Files = Map<string, string>;
const trees = new Map<string, Files>();
const commits = new Map<string, { parent: string | null; tree: string; author: { email: string } | null; message: string }>();
let head: string | null = null;
let forcedRace = false;

const putTree = (files: Files) => {
  const id = sha(JSON.stringify([...files].sort()));
  trees.set(id, files);
  return id;
};
const putCommit = (files: Files, parent: string | null, message = 'external', author: { email: string } | null = null) => {
  const id = sha(`${commits.size}:${message}`);
  commits.set(id, { parent, tree: putTree(files), author, message });
  return id;
};
function push(change: Record<string, string | null>) {
  const files = new Map(head ? trees.get(commits.get(head)!.tree)! : []);
  for (const [f, c] of Object.entries(change)) {
    if (c === null) files.delete(f);
    else files.set(f, c);
  }
  head = putCommit(files, head);
}
const files = () => trees.get(commits.get(head!)!.tree)!;
// Commits created by the system (not pushed by the test).
const ours = () => [...commits.values()].filter((c) => c.author);

let github: Server;
let githubUrl = '';
beforeAll(async () => {
  github = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const p = url.pathname.replace(/^\/api\/v3/, '');
      const body = raw ? JSON.parse(raw) : null;
      const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(data));
      const auth = req.headers.authorization;
      if (auth !== 'Bearer tok' && auth !== 'Bearer fine') return json({ message: 'Bad credentials' }, 401);
      if (p === '/user') {
        const headers: Record<string, string> = auth === 'Bearer tok' ? { 'x-oauth-scopes': 'repo, read:org', 'github-authentication-token-expiration': '2027-01-01 00:00:00 UTC' } : {};
        return json({ id: 7, login: 'octo', name: null, html_url: `${githubUrl}/octo` }, 200, headers);
      }
      const base = `/repos/${REPO}`;
      if (p === base) return json({ full_name: REPO });
      if (!p.startsWith(`${base}/`)) return json({ message: 'Not Found' }, 404);
      const rest = p.slice(base.length);
      let m: RegExpMatchArray | null;

      // Branch list: the fake has just one.
      if (req.method === 'GET' && rest.startsWith('/branches')) return json(head ? [{ name: 'main' }] : []);
      if (req.method === 'GET' && rest === '/git/ref/heads/main') {
        if (!commits.size) return json({ message: 'Git Repository is empty.' }, 409);
        return head ? json({ object: { sha: head } }) : json({ message: 'Not Found' }, 404);
      }
      if (req.method === 'GET' && (m = rest.match(/^\/git\/trees\/(\w+)$/))) {
        const t = commits.has(m[1]!) ? commits.get(m[1]!)!.tree : m[1]!;
        const tree = trees.get(t);
        if (!tree) return json({ message: 'Not Found' }, 404);
        return json({ truncated: false, tree: [...tree].map(([path, c]) => ({ path, type: 'blob', sha: sha(c) })) });
      }
      if (req.method === 'GET' && (m = rest.match(/^\/contents\/(.+)$/))) {
        const c = trees.get(commits.get(url.searchParams.get('ref')!)!.tree)!.get(decodeURIComponent(m[1]!));
        return c === undefined ? json({ message: 'Not Found' }, 404) : res.writeHead(200).end(c);
      }
      if (req.method === 'GET' && (m = rest.match(/^\/compare\/(\w+)\.\.\.(\w+)$/))) {
        let n = 0;
        for (let c: string | null = m[2]!; c && c !== m[1]; c = commits.get(c)!.parent) n++;
        return json({ ahead_by: n });
      }
      if (req.method === 'GET' && (m = rest.match(/^\/git\/commits\/(\w+)$/))) return json({ tree: { sha: commits.get(m[1]!)!.tree } });

      if (req.method === 'POST' && rest === '/git/trees') {
        if (!commits.size) return json({ message: 'Git Repository is empty.' }, 409);
        const next = new Map(body.base_tree ? trees.get(body.base_tree)! : []);
        for (const e of body.tree) {
          if (e.sha === null) next.delete(e.path);
          else next.set(e.path, e.content);
        }
        return json({ sha: putTree(next) }, 201);
      }
      if (req.method === 'POST' && rest === '/git/commits') {
        const id = sha(`${commits.size}:${body.message}`);
        commits.set(id, { parent: body.parents[0] ?? null, tree: body.tree, author: body.author, message: body.message });
        return json({ sha: id, html_url: `${githubUrl}/${REPO}/commit/${id}` }, 201);
      }
      if (req.method === 'PATCH' && rest === '/git/refs/heads/main') {
        // Someone pushed between reading the branch and moving the ref.
        if (forcedRace) push({ 'race.md': 'race\n' });
        if (commits.get(body.sha)!.parent !== head) return json({ message: 'Update is not a fast forward' }, 422);
        head = body.sha;
        return json({ object: { sha: head } });
      }
      if (req.method === 'PUT' && (m = rest.match(/^\/contents\/(.+)$/))) {
        const f = new Map(head ? trees.get(commits.get(head)!.tree)! : []);
        f.set(decodeURIComponent(m[1]!), Buffer.from(body.content, 'base64').toString('utf8'));
        head = putCommit(f, head, body.message, body.author);
        return json({ commit: { sha: head, html_url: `${githubUrl}/${REPO}/commit/${head}` } }, 201);
      }
      json({ message: 'Not Found' }, 404);
    });
  });
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve));
  githubUrl = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => github.close(() => resolve())));

const ctx = setupApp();

beforeEach(() => {
  trees.clear();
  commits.clear();
  head = null;
  forcedRace = false;
});

async function setup() {
  await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  await createUser(ctx.db, { email: 'owner@example.com' });
  const admin = client(ctx.app, await login(ctx.app, 'admin@example.com'));
  const spaceId: string = (await admin.post('/api/spaces', { name: 'Docs', slug: 'docs', gitProvider: 'github', gitHostUrl: githubUrl })).json().id;
  const ownerApi = client(ctx.app, await login(ctx.app, 'owner@example.com'));
  const base = `/api/spaces/${spaceId}`;
  return {
    base,
    token: `${base}/git-token`,
    admin,
    ownerApi,
    sync: async () => {
      const res = await ownerApi.post(`${base}/sync`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json() as SyncResultDto;
    },
    status: async () => (await ownerApi.get(`${base}/sync`)).json() as SyncStatusDto,
    tree: async () => (await ownerApi.get(`${base}/tree`)).json() as TreeNodeDto[],
  };
}

const byPath = (tree: TreeNodeDto[]) => Object.fromEntries(tree.map((n) => [n.path, n]));

describe('github token', () => {
  it('verifies the project token on GitHub Enterprise and reports scopes and expiry when GitHub sends them', async () => {
    const s = await setup();
    expect((await s.ownerApi.get(s.token)).json()).toEqual({ provider: 'github', hostUrl: githubUrl, available: true, connection: null });
    expect((await s.ownerApi.put(s.token, { token: 'wrong' })).json().error).toBe('invalid_token');

    const classic = (await s.ownerApi.put(s.token, { token: 'tok' })).json() as GitTokenStatusDto;
    expect(classic.connection).toMatchObject({ username: 'octo', name: 'octo', scopes: ['repo', 'read:org'], expiresAt: '2027-01-01' });
    // Fine-grained token: GitHub reports neither scopes nor expiry.
    const fine = (await s.ownerApi.put(s.token, { token: 'fine' })).json() as GitTokenStatusDto;
    expect(fine.connection).toMatchObject({ scopes: null, expiresAt: null });
  });
});

describe('github sync', () => {
  it('requires a repository and a connected token', async () => {
    const s = await setup();
    expect(await s.status()).toMatchObject({ provider: 'github', configured: false, connected: false });
    expect((await s.ownerApi.post(`${s.base}/sync`)).json().error).toBe('github_repo_missing');
    expect((await s.ownerApi.patch(s.base, { githubRepo: 'not a repo' })).statusCode).toBe(400);
    await s.ownerApi.patch(s.base, { githubRepo: REPO });
    expect((await s.ownerApi.post(`${s.base}/sync`)).json().error).toBe('git_token_missing');
  });

  it('pushes into an empty repository, then imports and pushes changes both ways', async () => {
    const s = await setup();
    await s.ownerApi.patch(s.base, { githubRepo: REPO });
    await s.ownerApi.put(s.token, { token: 'tok' });
    const pay = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'folder', name: 'Pay' })).json() as DocDto;
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: pay.id, kind: 'doc', name: 'Card', body: 'v1' });
    const old = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Old', body: 'old' })).json() as DocDto;

    // Empty repo: first file via the Contents API, the rest in a commit on top.
    const first = await s.sync();
    expect(first).toMatchObject({ pushed: 3, commitSha: head, commitUrl: `${githubUrl}/${REPO}/commit/${head}` });
    expect([...files().keys()].sort()).toEqual(['old.md', 'pay/card.md', 'pay/index.md']);
    expect(ours().every((c) => c.author!.email === 'owner@example.com')).toBe(true);
    expect(await s.status()).toMatchObject({ configured: true, connected: true, pendingChanges: 0, incomingCommits: 0 });

    push({ 'pay/card.md': 'from github\n', 'pay/new.md': '# New\n', 'README.md': 'not a doc\n' });
    await s.ownerApi.delete(`${s.base}/nodes/${old.id}`);
    expect((await s.status()).incomingCommits).toBe(1);
    const second = await s.sync();
    expect(second).toMatchObject({ imported: ['pay/card.md', 'pay/new.md'], pushed: 1, conflicts: [] });
    expect([...files().keys()].sort()).toEqual(['README.md', 'pay/card.md', 'pay/index.md', 'pay/new.md']);
    expect(Object.keys(byPath(await s.tree())).sort()).toEqual(['pay', 'pay/card', 'pay/new']);

    // Folder move in the UI: old files deleted, new ones created in one commit.
    await s.ownerApi.patch(`${s.base}/nodes/${pay.id}`, { baseVersionId: byPath(await s.tree()).pay!.versionId, slug: 'payments' });
    expect((await s.sync()).pushed).toBe(3);
    expect([...files().keys()].sort()).toEqual(['README.md', 'payments/card.md', 'payments/index.md', 'payments/new.md']);
    expect(files().get('payments/card.md')).toBe('from github\n');
  });

  it("doesn't overwrite a commit pushed during sync", async () => {
    const s = await setup();
    await s.ownerApi.patch(s.base, { githubRepo: REPO });
    await s.ownerApi.put(s.token, { token: 'tok' });
    push({ 'a.md': 'a\n' });
    await s.sync();
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'B', body: 'b' });
    forcedRace = true;
    const res = await s.ownerApi.post(`${s.base}/sync`);
    expect(res.json().error).toBe('branch_moved');
    expect(files().has('race.md')).toBe(true);
    expect(files().has('b.md')).toBe(false);
    // The sync rolled back entirely: the edit is still waiting to be pushed.
    forcedRace = false;
    expect((await s.status()).pendingChanges).toBe(1);
  });
});
