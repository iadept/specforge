import { conflict, HttpError } from './errors.js';
import type { CommitAction, CommitInput, CompareDiff, DocsRepo } from './sync/repo.js';

// Минимальный клиент GitHub REST API с токеном проекта (classic или fine-grained).

// API github.com — api.github.com, у GitHub Enterprise Server — <адрес>/api/v3.
export const githubApiUrl = (webUrl: string) => (new URL(webUrl).host === 'github.com' ? 'https://api.github.com' : `${webUrl}/api/v3`);
export type GithubUser = { id: number; login: string; name: string | null; html_url: string };

const TIMEOUT_MS = 15_000;

type Reply = { status: number; text: string; headers: Headers; json: <T>() => T };

async function call(apiUrl: string, token: string, method: string, path: string, payload?: unknown, accept = 'application/vnd.github+json'): Promise<Reply> {
  let res: Response;
  try {
    res = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, 'github_unreachable', `Can't reach GitHub at ${apiUrl}`);
  }
  // Текст файла отдаётся как есть: разбирать его как JSON нельзя.
  const text = await res.text();
  return { status: res.status, text, headers: res.headers, json: <T>() => JSON.parse(text) as T };
}

const githubMessage = (r: Reply) => {
  try {
    return String(r.json<{ message?: unknown }>().message ?? '');
  } catch {
    return '';
  }
};

function fail(r: Reply, what: string): never {
  if (r.status === 401) throw new HttpError(400, 'github_token_rejected', 'GitHub rejected the project token. Replace it in the project settings.');
  if (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0') {
    throw new HttpError(429, 'github_rate_limited', 'GitHub API rate limit exceeded, try again later');
  }
  if (r.status === 403) throw new HttpError(403, 'github_forbidden', `The project's GitHub token isn't allowed to ${what}`);
  if (r.status === 404) throw new HttpError(404, 'github_not_found', `GitHub repository not found or not accessible: ${what}`);
  const detail = githubMessage(r);
  throw new HttpError(502, 'github_error', `GitHub couldn't ${what} (${r.status}${detail ? `: ${detail}` : ''})`);
}

// Проверяет токен: владелец, scopes (только у classic-токенов) и срок действия, если он задан.
export async function inspectGithubToken(apiUrl: string, token: string) {
  const me = await call(apiUrl, token, 'GET', '/user');
  if (me.status === 401 || me.status === 403) {
    throw new HttpError(400, 'invalid_token', 'GitHub rejected this token: it is wrong, expired or revoked');
  }
  if (me.status !== 200) throw new HttpError(502, 'github_error', `GitHub answered ${me.status}`);
  const scopes = me.headers.get('x-oauth-scopes');
  // «2026-12-01 00:00:00 UTC» → «2026-12-01».
  const expires = me.headers.get('github-authentication-token-expiration');
  return {
    user: me.json<GithubUser>(),
    scopes: scopes === null ? null : scopes.split(',').map((s) => s.trim()).filter(Boolean),
    expiresAt: expires ? expires.slice(0, 10) : null,
  };
}

// Путь в URL: сегменты кодируются, «/» между ними остаются.
const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

type Commit = { id: string; url: string | null };
type TreeEntry = { path: string; mode: string; type: 'blob'; sha?: string | null; content?: string };

function treeEntries(actions: CommitAction[]): TreeEntry[] {
  const entries: TreeEntry[] = [];
  const blob = (path: string, rest: Partial<TreeEntry>): TreeEntry => ({ path, mode: '100644', type: 'blob', ...rest });
  for (const a of actions) {
    if (a.action === 'delete') entries.push(blob(a.file_path, { sha: null }));
    else {
      if (a.action === 'move' && a.previous_path) entries.push(blob(a.previous_path, { sha: null }));
      entries.push(blob(a.file_path, { content: a.content ?? '' }));
    }
  }
  return entries;
}

// Репозиторий GitHub «owner/name». Коммит собирается через Git Data API: дерево поверх прежнего, коммит,
// перевод ветки без force — если кто-то успел запушить, коммит не ляжет поверх чужого.
export function githubRepo(apiUrl: string, token: string, fullName: string): DocsRepo {
  const repo = `/repos/${encodePath(fullName)}`;
  const get = (path: string, accept?: string) => call(apiUrl, token, 'GET', `${repo}${path}`, undefined, accept);
  const post = (path: string, payload: unknown) => call(apiUrl, token, 'POST', `${repo}${path}`, payload);

  // Файлы дерева коммита: путь → SHA блоба.
  async function tree(ref: string) {
    const r = await get(`/git/trees/${encodeURIComponent(ref)}?recursive=1`);
    if (r.status !== 200) fail(r, 'list repository files');
    const body = r.json<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>();
    if (body.truncated) throw new HttpError(502, 'github_tree_truncated', 'The repository is too large for the GitHub tree API');
    return new Map(body.tree.filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
  }

  async function branchHead(branch: string): Promise<string | null> {
    const r = await get(`/git/ref/heads/${encodePath(branch)}`);
    // 409 — в репозитории нет ни одного коммита.
    if (r.status === 409) return null;
    if (r.status === 404) {
      // Отличаем «нет ветки» от «нет репозитория»: репозиторий без доступа тоже отвечает 404.
      const found = await call(apiUrl, token, 'GET', repo);
      if (found.status !== 200) fail(found, `open repository ${fullName}`);
      return null;
    }
    if (r.status !== 200) fail(r, `read branch ${branch}`);
    return r.json<{ object: { sha: string } }>().object.sha;
  }

  // Пустой репозиторий Git Data API не принимает: первый файл создаётся через Contents API, остальное — коммитом поверх.
  async function bootstrap(input: CommitInput): Promise<Commit> {
    const first = input.actions.findIndex((a) => a.action !== 'delete');
    if (first < 0) throw new HttpError(400, 'nothing_to_commit', 'Nothing to commit to an empty repository');
    const a = input.actions[first]!;
    const r = await call(apiUrl, token, 'PUT', `${repo}/contents/${encodePath(a.file_path)}`, {
      message: input.message,
      content: Buffer.from(a.content ?? '', 'utf8').toString('base64'),
      branch: input.branch,
      author: { name: input.authorName, email: input.authorEmail },
    });
    if (r.status !== 201 && r.status !== 200) fail(r, `push to ${input.branch}`);
    const commit = r.json<{ commit: { sha: string; html_url: string } }>().commit;
    const rest = input.actions.filter((x, i) => i !== first && x.action !== 'delete');
    if (!rest.length) return { id: commit.sha, url: commit.html_url };
    return commitOnto(input, rest, commit.sha);
  }

  // head — вершина ветки (null — ветки нет); base — коммит, поверх которого строится новый: head или начало новой ветки.
  async function commitOnto(input: CommitInput, actions: CommitAction[], head: string | null, base: string | null = head): Promise<Commit> {
    let baseTree: string | undefined;
    if (base) {
      const c = await get(`/git/commits/${base}`);
      if (c.status !== 200) fail(c, `read commit ${base}`);
      baseTree = c.json<{ tree: { sha: string } }>().tree.sha;
    }
    const entries = treeEntries(actions).filter((e) => baseTree || e.sha !== null);
    const t = await post('/git/trees', { ...(baseTree ? { base_tree: baseTree } : {}), tree: entries });
    if (t.status === 409 && !base) return bootstrap({ ...input, actions });
    if (t.status !== 201) fail(t, 'build the commit tree');

    const c = await post('/git/commits', {
      message: input.message,
      tree: t.json<{ sha: string }>().sha,
      parents: base ? [base] : [],
      author: { name: input.authorName, email: input.authorEmail },
    });
    if (c.status !== 201) fail(c, 'create the commit');
    const commit = c.json<{ sha: string; html_url: string }>();

    const ref = head
      ? await call(apiUrl, token, 'PATCH', `${repo}/git/refs/heads/${encodePath(input.branch)}`, { sha: commit.sha, force: false })
      : await post('/git/refs', { ref: `refs/heads/${input.branch}`, sha: commit.sha });
    if (ref.status === 422) throw conflict('branch_moved', `Branch ${input.branch} changed on GitHub during sync, try again`);
    if (ref.status !== 200 && ref.status !== 201) fail(ref, `push to ${input.branch}`);
    return { id: commit.sha, url: commit.html_url };
  }

  return {
    branchHead,

    async listBranches() {
      const names: string[] = [];
      for (let page = 1; ; page++) {
        const r = await get(`/branches?per_page=100&page=${page}`);
        if (r.status !== 200) fail(r, 'list branches');
        const batch = r.json<{ name: string }[]>();
        names.push(...batch.map((b) => b.name));
        if (batch.length < 100) return names;
      }
    },

    async listFiles(ref) {
      return [...(await tree(ref)).keys()];
    },

    async readFile(file, ref) {
      const r = await get(`/contents/${encodePath(file)}?ref=${encodeURIComponent(ref)}`, 'application/vnd.github.raw+json');
      if (r.status !== 200) fail(r, `read ${file}`);
      return r.text;
    },

    // Число коммитов — из compare, файлы — прямым сравнением деревьев: compare отдаёт не больше 300 файлов.
    async compare(from, to) {
      const r = await get(`/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}?per_page=1`);
      if (r.status !== 200) fail(r, 'compare commits');
      const [before, after] = await Promise.all([tree(from), tree(to)]);
      const diffs: CompareDiff[] = [];
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        if (before.get(path) === after.get(path)) continue;
        diffs.push({ old_path: path, new_path: path, new_file: !before.has(path), deleted_file: !after.has(path), renamed_file: false });
      }
      return { commits: r.json<{ ahead_by: number }>().ahead_by, diffs };
    },

    async commit(input) {
      const head = await branchHead(input.branch);
      return commitOnto(input, input.actions, head, head ?? input.startFrom ?? null);
    },

    async createBranch(branch, from) {
      if (await branchHead(branch)) return;
      const r = await post('/git/refs', { ref: `refs/heads/${branch}`, sha: from });
      // 422 — ветку успели создать.
      if (r.status !== 201 && r.status !== 422) fail(r, `create branch ${branch}`);
    },

    async deleteBranch(branch) {
      if (!(await branchHead(branch))) return;
      const r = await call(apiUrl, token, 'DELETE', `${repo}/git/refs/heads/${encodePath(branch)}`);
      // 422 — ветку успели удалить.
      if (r.status !== 204 && r.status !== 422) fail(r, `delete branch ${branch}`);
    },
  };
}
