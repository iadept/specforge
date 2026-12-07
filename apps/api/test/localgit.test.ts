import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DocDto, SyncResultDto, SyncStatusDto, TreeNodeDto } from '@specforge/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { client, createUser, login, setupApp } from './helpers.js';

// Настоящие git-репозитории во временном каталоге: он же GIT_LOCAL_ROOT.
const root = mkdtempSync(join(tmpdir(), 'specforge-git-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();

let n = 0;
let repoName = '';
beforeEach(() => {
  repoName = `repo-${++n}`;
});

// Обычный репозиторий с извлечённой веткой main.
function workRepo() {
  const dir = join(root, repoName);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  return dir;
}
function commitFiles(dir: string, change: Record<string, string>) {
  for (const [f, c] of Object.entries(change)) {
    execFileSync('mkdir', ['-p', join(dir, f, '..')]);
    writeFileSync(join(dir, f), c);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'dev change');
}

const ctx = setupApp(() => ({ gitLocalRoot: root }));

async function setup() {
  await createUser(ctx.db, { email: 'admin@example.com', isAdmin: true });
  await createUser(ctx.db, { email: 'owner@example.com' });
  const admin = client(ctx.app, await login(ctx.app, 'admin@example.com'));
  const created = await admin.post('/api/spaces', { name: 'Docs', slug: `docs-${n}`, gitProvider: 'local', localRepoPath: repoName });
  expect(created.statusCode, created.body).toBe(201);
  const base = `/api/spaces/${created.json().id}`;
  const ownerApi = client(ctx.app, await login(ctx.app, 'owner@example.com'));
  return {
    base,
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

describe('local git folder', () => {
  it('syncs with a bare repository without a token', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    expect(await s.status()).toMatchObject({ provider: 'local', configured: true, connected: true, incomingCommits: 0 });

    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' });
    const first = await s.sync();
    expect(first).toMatchObject({ pushed: 1, commitUrl: null });
    expect(git(bare, 'rev-parse', 'main')).toBe(first.commitSha);
    expect(git(bare, 'show', 'main:intro.md')).toBe('Hello');
    expect(git(bare, 'log', '-1', '--format=%an <%ae> / %cn', 'main')).toBe('owner <owner@example.com> / Specforge');

    // Разработчик пушит в bare-репозиторий из своего клона.
    const clone = join(root, `${repoName}-clone`);
    execFileSync('git', ['clone', '-q', bare, clone]);
    commitFiles(clone, { 'intro.md': 'Hello from git\n', 'guide/setup.md': 'Setup\n' });
    git(clone, 'push', '-q', 'origin', 'main');
    expect((await s.status()).incomingCommits).toBe(1);

    const second = await s.sync();
    expect(second).toMatchObject({ imported: ['intro.md', 'guide/setup.md'], conflicts: [] });
    // Папка guide без index.md: система дописывает его в ветку.
    expect(second.pushed).toBe(1);
    expect(Object.keys(Object.fromEntries((await s.tree()).map((t) => [t.path, t]))).sort()).toEqual(['guide', 'guide/setup', 'intro']);
    expect(await s.status()).toMatchObject({ pendingChanges: 0, incomingCommits: 0 });
  });

  it('turns a branch without a feature into a feature, once', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' });
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Old', body: 'Remove me' });
    expect(await s.sync()).toMatchObject({ newFeatures: [], failedBranches: [] });

    // Разработчик ведёт документацию в своей ветке: правка, новый документ в новой папке, удаление.
    const clone = join(root, `${repoName}-clone`);
    execFileSync('git', ['clone', '-q', bare, clone]);
    git(clone, 'checkout', '-q', '-b', 'payments-spec');
    commitFiles(clone, { 'intro.md': 'Hello, branch\n', 'payments/refunds.md': 'Refunds\n' });
    git(clone, 'rm', '-q', 'old.md');
    git(clone, 'commit', '-q', '-m', 'remove old');
    git(clone, 'push', '-q', 'origin', 'payments-spec');

    const synced = await s.sync();
    expect(synced).toMatchObject({ newFeatures: ['payments-spec'], failedBranches: [], imported: [] });

    const list = (await s.ownerApi.get(`${s.base}/changesets`)).json() as { id: string; title: string; status: string; gitBranch: string; changeCount: number }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'payments-spec', status: 'draft', gitBranch: 'payments-spec', changeCount: 4 });

    // Черновик содержит файлы ветки, main не тронут.
    const url = `${s.base}/changesets/${list[0]!.id}`;
    expect(((await s.ownerApi.get(`${url}/tree`)).json() as TreeNodeDto[]).map((t) => t.path).sort()).toEqual(['intro', 'payments', 'payments/refunds']);
    expect((await s.tree()).map((t) => t.path).sort()).toEqual(['intro', 'old']);
    const diff = (await s.ownerApi.get(`${url}/diff`)).json() as { newFile: string | null; oldFile: string | null }[];
    expect(diff.map((d) => d.newFile ?? d.oldFile).sort()).toEqual(['intro.md', 'old.md', 'payments/index.md', 'payments/refunds.md']);

    // Повторная синхронизация второй фичи на ту же ветку не создаёт.
    expect(await s.sync()).toMatchObject({ newFeatures: [], failedBranches: [] });
    expect((await s.ownerApi.get(`${s.base}/changesets`)).json()).toHaveLength(1);
  });

  it('pushes a feature to its own branch, starting from the default branch', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    // Выгрузка вручную: автосинхронизация выключена.
    await s.ownerApi.patch(s.base, { autoSyncFeatures: false });
    const intro = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' })).json() as DocDto;
    await s.sync();

    const created = await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' });
    const feature = created.json() as { id: string };
    const url = `${s.base}/changesets/${feature.id}`;
    await s.ownerApi.patch(`${url}/nodes/${intro.id}`, { baseVersionId: intro.versionId, body: 'Hello, feature' });
    await s.ownerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Refunds', body: 'New doc' });

    const first = await s.ownerApi.post(`${url}/sync`);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ branch: 'refunds-api', pushed: 2 });
    expect(git(bare, 'log', '-1', '--format=%s', 'refunds-api')).toBe('Feature: Refunds API');
    expect(git(bare, 'show', 'refunds-api:intro.md')).toBe('Hello, feature');
    expect(git(bare, 'show', 'refunds-api:refunds.md')).toBe('New doc');
    // Ветка фичи выросла из main; сам main не тронут.
    expect(git(bare, 'merge-base', 'main', 'refunds-api')).toBe(git(bare, 'rev-parse', 'main'));
    expect(git(bare, 'show', 'main:intro.md')).toBe('Hello');
    expect(((await s.ownerApi.get(url)).json() as { gitBranch: string }).gitBranch).toBe('refunds-api');

    // Повторная выгрузка без правок ничего не коммитит.
    expect((await s.ownerApi.post(`${url}/sync`)).json()).toMatchObject({ pushed: 0 });

    // Сообщение коммитов фичи настраивается; $name — название фичи.
    await s.ownerApi.patch(s.base, { featureCommitMessage: 'docs($name): update' });
    await s.ownerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Extra', body: 'e' });
    await s.ownerApi.post(`${url}/sync`);
    expect(git(bare, 'log', '-1', '--format=%s', 'refunds-api')).toBe('docs(Refunds API): update');

    // Фича с названием ветки по умолчанию не пишет в main.
    const named = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Main' })).json() as { id: string };
    const namedUrl = `${s.base}/changesets/${named.id}`;
    await s.ownerApi.patch(`${namedUrl}/nodes/${intro.id}`, { baseVersionId: intro.versionId, body: 'Not main' });
    expect((await s.ownerApi.post(`${namedUrl}/sync`)).json()).toMatchObject({ branch: `main-${named.id.slice(0, 8)}`, pushed: 1 });
    expect(git(bare, 'show', 'main:intro.md')).toBe('Hello');
  });

  it('on Done pushes main to the default branch and deletes the feature branch', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    const intro = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' })).json() as DocDto;
    await s.sync();
    const url = `${s.base}/changesets/${(await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' })).json().id}`;
    await s.ownerApi.patch(`${url}/nodes/${intro.id}`, { baseVersionId: intro.versionId, body: 'Hello, feature' });
    await s.ownerApi.post(`${url}/sync`);

    const done = await s.ownerApi.post(`${url}/merge`);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ status: 'done', gitBranch: null, git: { deletedBranch: 'refunds-api', error: null, sync: { pushed: 1 } } });
    expect(git(bare, 'show', 'main:intro.md')).toBe('Hello, feature');
    // Коммит в main называется по фиче.
    expect(git(bare, 'log', '-1', '--format=%s', 'main')).toBe('Refunds API');
    expect(git(bare, 'branch', '--list', 'refunds-api')).toBe('');
  });

  it('follows the project git settings for branches and the done commit message', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    const intro = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' })).json() as DocDto;
    await s.sync();
    expect((await s.ownerApi.get(s.base)).json()).toMatchObject({
      createBranchOnCreate: true,
      deleteBranchOnDone: true,
      deleteBranchOnDelete: true,
      featureDoneCommitMessage: '$name',
    });

    // Удаление фичи удаляет и её ветку.
    const dropped = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Dropped' })).json() as { id: string; gitBranch: string };
    expect(dropped.gitBranch).toBe('dropped');
    expect((await s.ownerApi.delete(`${s.base}/changesets/${dropped.id}`)).statusCode).toBe(204);
    expect(git(bare, 'branch', '--list', 'dropped')).toBe('');

    const settings = { createBranchOnCreate: false, deleteBranchOnDone: false, deleteBranchOnDelete: false, featureDoneCommitMessage: 'docs: $name done' };
    expect((await s.ownerApi.patch(s.base, settings)).json()).toMatchObject(settings);

    // Ветка не создаётся вместе с фичей и не удаляется вместе с ней.
    const kept = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Kept' })).json() as { id: string; gitBranch: string | null };
    expect(kept.gitBranch).toBeNull();
    expect(git(bare, 'branch', '--list', 'kept')).toBe('');
    // Ветку создаёт первая выгрузка (здесь — автосинхронизация правки).
    await s.ownerApi.post(`${s.base}/changesets/${kept.id}/nodes`, { parentId: null, kind: 'doc', name: 'Kept', body: 'k' });
    expect(git(bare, 'show', 'kept:kept.md')).toBe('k');
    await s.ownerApi.delete(`${s.base}/changesets/${kept.id}`);
    expect(git(bare, 'branch', '--list', 'kept')).not.toBe('');

    // Done: main уходит в git с настроенным сообщением, ветка фичи остаётся.
    const url = `${s.base}/changesets/${(await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' })).json().id}`;
    await s.ownerApi.patch(`${url}/nodes/${intro.id}`, { baseVersionId: intro.versionId, body: 'Hello, feature' });
    const done = await s.ownerApi.post(`${url}/merge`);
    expect(done.json()).toMatchObject({ status: 'done', gitBranch: 'refunds-api', git: { deletedBranch: null, error: null, sync: { pushed: 1 } } });
    expect(git(bare, 'log', '-1', '--format=%s', 'main')).toBe('docs: Refunds API done');
    expect(git(bare, 'branch', '--list', 'refunds-api')).not.toBe('');
  });

  it('pushes main on Done even when the feature has no branch', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    const intro = (await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' })).json() as DocDto;
    await s.sync();
    await s.ownerApi.patch(s.base, { createBranchOnCreate: false, autoSyncFeatures: false });
    const url = `${s.base}/changesets/${(await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' })).json().id}`;
    await s.ownerApi.patch(`${url}/nodes/${intro.id}`, { baseVersionId: intro.versionId, body: 'Hello, feature' });

    const done = await s.ownerApi.post(`${url}/merge`);
    expect(done.json()).toMatchObject({ status: 'done', gitBranch: null, git: { deletedBranch: null, error: null, sync: { pushed: 1 } } });
    expect(git(bare, 'show', 'main:intro.md')).toBe('Hello, feature');
  });

  it('renames the feature branch together with the feature', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' });
    await s.sync();
    const created = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' })).json() as { id: string; gitBranch: string; gitState: string };
    // Ветка создаётся вместе с фичей, ещё без выгрузки.
    expect(created).toMatchObject({ gitBranch: 'refunds-api', gitState: 'synced' });
    expect(git(bare, 'rev-parse', 'refunds-api')).toBe(git(bare, 'rev-parse', 'main'));
    const url = `${s.base}/changesets/${created.id}`;

    const res = await s.ownerApi.patch(url, { title: 'Payments API' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ title: 'Payments API', gitBranch: 'payments-api', gitState: 'synced' });
    expect(git(bare, 'branch', '--list', 'refunds-api')).toBe('');
    expect(git(bare, 'rev-parse', 'payments-api')).toBe(git(bare, 'rev-parse', 'main'));

    // Имя занято другой веткой: фича переименовывается, ветка остаётся прежней.
    git(bare, 'branch', 'cards-api', 'main');
    const taken = await s.ownerApi.patch(url, { title: 'Cards API' });
    expect(taken.statusCode, taken.body).toBe(200);
    expect(taken.json()).toMatchObject({ title: 'Cards API', gitBranch: 'payments-api' });
    expect(git(bare, 'branch', '--list', 'payments-api')).not.toBe('');
  });

  it('pushes feature edits to the branch right away, unless auto sync is off', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' });
    await s.sync();
    const created = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' })).json() as { id: string };
    const url = `${s.base}/changesets/${created.id}`;

    // Включено по умолчанию.
    expect(((await s.ownerApi.get(s.base)).json() as { autoSyncFeatures: boolean }).autoSyncFeatures).toBe(true);
    await s.ownerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Refunds', body: 'New doc' });
    expect(git(bare, 'show', 'refunds-api:refunds.md')).toBe('New doc');
    expect(((await s.ownerApi.get(url)).json() as { gitState: string }).gitState).toBe('synced');

    // Выключено: правка остаётся только в черновике, фича показывает «has changes».
    expect((await s.ownerApi.patch(s.base, { autoSyncFeatures: false })).json()).toMatchObject({ autoSyncFeatures: false });
    await s.ownerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Manual', body: 'm' });
    expect(() => git(bare, 'show', 'refunds-api:manual.md')).toThrow();
    expect(((await s.ownerApi.get(url)).json() as { gitState: string }).gitState).toBe('changed');
  });

  it('pulls commits added to the feature branch in git on Sync, and keeps such a feature out of auto sync', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' });
    await s.sync();
    const created = (await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' })).json() as { id: string };
    const url = `${s.base}/changesets/${created.id}`;
    const state = async () => (await s.ownerApi.get(url)).json() as { gitState: string; branchAhead: boolean };
    await s.ownerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Refunds', body: 'New doc' });
    expect(await state()).toMatchObject({ gitState: 'synced', branchAhead: false });

    // Коммит прямо в ветку фичи, мимо Specforge: правка refunds.md и новый файл.
    const head = git(bare, 'rev-parse', 'refunds-api');
    const blob = (text: string) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: bare, env: ENV, encoding: 'utf8', input: text }).trim();
    const entries = git(bare, 'ls-tree', head)
      .split('\n')
      .filter((l) => !l.endsWith('\trefunds.md'));
    entries.push(`100644 blob ${blob('Edited in git\n')}\trefunds.md`, `100644 blob ${blob('From git\n')}\tgit-doc.md`);
    const tree = execFileSync('git', ['mktree'], { cwd: bare, env: ENV, encoding: 'utf8', input: `${entries.join('\n')}\n` }).trim();
    const next = git(bare, 'commit-tree', tree, '-p', head, '-m', 'Edit in git');
    git(bare, 'update-ref', 'refs/heads/refunds-api', next);
    expect(await state()).toMatchObject({ gitState: 'changed', branchAhead: true });
    const list = (await s.ownerApi.get(`${s.base}/changesets`)).json() as { id: string; branchAhead: boolean }[];
    expect(list.find((f) => f.id === created.id)!.branchAhead).toBe(true);

    // Автовыгрузка не трогает ветку с чужим коммитом; ручной Sync сначала забирает его в черновик, потом выгружает остальное.
    await s.ownerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'More', body: 'm' });
    expect(git(bare, 'rev-parse', 'refunds-api')).toBe(next);
    const synced = await s.ownerApi.post(`${url}/sync`);
    expect(synced.statusCode, synced.body).toBe(200);
    expect(synced.json()).toMatchObject({ pulled: 2, pushed: 1 });
    expect(await state()).toMatchObject({ gitState: 'synced', branchAhead: false });
    expect(git(bare, 'show', 'refunds-api:more.md')).toBe('m');
    // Файлы git остались в ветке и появились в черновике.
    expect(git(bare, 'show', 'refunds-api:refunds.md')).toBe('Edited in git');
    const tree2 = (await s.ownerApi.get(`${url}/tree`)).json() as { path: string }[];
    expect(tree2.map((n) => n.path)).toEqual(expect.arrayContaining(['git-doc', 'refunds', 'more']));
  });

  it('deletes the feature branch on request, leaving the draft as is', async () => {
    const bare = join(root, repoName);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const s = await setup();
    await s.ownerApi.post(`${s.base}/nodes`, { parentId: null, kind: 'doc', name: 'Intro', body: 'Hello' });
    await s.sync();
    const url = `${s.base}/changesets/${(await s.ownerApi.post(`${s.base}/changesets`, { title: 'Refunds API' })).json().id}`;
    await s.ownerApi.post(`${url}/nodes`, { parentId: null, kind: 'doc', name: 'Refunds', body: 'New doc' });
    await s.ownerApi.post(`${url}/sync`);

    const res = await s.ownerApi.delete(`${url}/branch`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ gitBranch: null, changeCount: 1 });
    expect(git(bare, 'branch', '--list', 'refunds-api')).toBe('');
    expect((await s.ownerApi.delete(`${url}/branch`)).statusCode).toBe(409);
  });

  it('updates the checked-out copy of a regular repository and keeps unrelated local edits', async () => {
    const dir = workRepo();
    commitFiles(dir, { 'notes.md': 'v1\n', 'README.md': 'repo\n' });
    const s = await setup();
    await s.sync();
    const notes = (await s.tree()).find((t) => t.path === 'notes')!;
    writeFileSync(join(dir, 'README.md'), 'uncommitted\n');

    const doc = (await s.ownerApi.get(`${s.base}/nodes/${notes.id}`)).json() as DocDto;
    await s.ownerApi.patch(`${s.base}/nodes/${notes.id}`, { baseVersionId: doc.versionId, body: 'v2' });
    expect((await s.sync()).pushed).toBe(1);
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('v2\n');
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('uncommitted\n');
    expect(git(dir, 'status', '--porcelain')).toBe('M README.md');
  });

  it('keeps a nested document in its folder when it is edited in git after a feature was merged', async () => {
    const dir = workRepo();
    commitFiles(dir, { 'feature/index.md': '', 'feature/list.md': 'v1\n', 'root.md': 'r\n' });
    const s = await setup();
    await s.sync();
    const list = (await s.tree()).find((t) => t.path === 'feature/list')!;
    const url = `${s.base}/changesets/${(await s.ownerApi.post(`${s.base}/changesets`, { title: 'Files' })).json().id}`;
    await s.ownerApi.patch(`${url}/nodes/${list.id}`, { baseVersionId: list.versionId, body: 'v2' });
    await s.ownerApi.post(`${url}/sync`);
    const done = await s.ownerApi.post(`${url}/merge`);
    expect(done.statusCode, done.body).toBe(200);

    commitFiles(dir, { 'feature/list.md': 'v3\n' });
    const res = await s.sync();
    expect(res.imported).toEqual(['feature/list.md']);
    const tree = await s.tree();
    expect(tree.map((t) => t.path).sort()).toEqual(['feature', 'feature/list', 'root']);
    expect(tree.find((t) => t.path === 'feature/list')!.id).toBe(list.id);
  });

  it("refuses to overwrite uncommitted edits to a file it needs to write", async () => {
    const dir = workRepo();
    commitFiles(dir, { 'notes.md': 'v1\n' });
    const s = await setup();
    await s.sync();
    const notes = (await s.tree()).find((t) => t.path === 'notes')!;
    writeFileSync(join(dir, 'notes.md'), 'uncommitted\n');
    const doc = (await s.ownerApi.get(`${s.base}/nodes/${notes.id}`)).json() as DocDto;
    await s.ownerApi.patch(`${s.base}/nodes/${notes.id}`, { baseVersionId: doc.versionId, body: 'v2' });

    const res = await s.ownerApi.post(`${s.base}/sync`);
    expect(res.json().error).toBe('worktree_dirty');
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('uncommitted\n');
    expect(git(dir, 'log', '--format=%s')).toBe('dev change');
    expect((await s.status()).pendingChanges).toBe(1);
  });

  it('keeps paths inside the root and lets only admins set them', async () => {
    workRepo();
    const s = await setup();
    expect((await s.ownerApi.patch(s.base, { localRepoPath: '../etc' })).statusCode).toBe(400);
    expect((await s.ownerApi.patch(s.base, { localRepoPath: '/etc' })).statusCode).toBe(400);
    expect((await s.ownerApi.patch(s.base, { localRepoPath: 'other' })).statusCode).toBe(403);
    // Тот же путь владелец может прислать вместе с другими полями.
    expect((await s.ownerApi.patch(s.base, { localRepoPath: repoName, name: 'Renamed' })).statusCode).toBe(200);

    expect((await s.admin.patch(s.base, { localRepoPath: 'missing' })).statusCode).toBe(200);
    expect((await s.status()).incomingError).toMatch(/No git repository/);
    expect((await s.ownerApi.post(`${s.base}/sync`)).json().error).toBe('local_repo_not_found');
  });

  it('forgets the last sync point when the repository changes', async () => {
    const dir = workRepo();
    commitFiles(dir, { 'a.md': 'a\n' });
    const s = await setup();
    await s.sync();
    expect((await s.status()).lastSyncedSha).not.toBeNull();
    const other = `${repoName}-other`;
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, other)]);
    await s.admin.patch(s.base, { localRepoPath: other });
    expect((await s.status()).lastSyncedSha).toBeNull();
    // Новый пустой репозиторий получает всё дерево.
    expect((await s.sync()).pushed).toBe(1);
    expect(git(join(root, other), 'show', 'main:a.md')).toBe('a');
  });
});

describe('local git folder without GIT_LOCAL_ROOT', () => {
  it('is rejected at project setup', async () => {
    const off = setupAppOff;
    await createUser(off.db, { email: 'admin@example.com', isAdmin: true });
    const admin = client(off.app, await login(off.app, 'admin@example.com'));
    const res = await admin.post('/api/spaces', { name: 'X', slug: 'x', gitProvider: 'local', localRepoPath: 'x' });
    expect(res.json().error).toBe('local_git_unavailable');
  });
});

const setupAppOff = setupApp();
