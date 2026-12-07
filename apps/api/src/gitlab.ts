import { HttpError } from './errors.js';
import type { CommitInput, CompareDiff, DocsRepo } from './sync/repo.js';

// Minimal GitLab REST API v4 client using the project token.
export type GitlabUser = { id: number; username: string; name: string; web_url: string };
export type GitlabTokenInfo = { name: string; scopes: string[]; expires_at: string | null };

const TIMEOUT_MS = 15_000;

type Reply<T> = { status: number; body: T | null; headers: Headers };

async function call<T>(baseUrl: string, token: string, method: string, path: string, payload?: unknown): Promise<Reply<T>> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/v4${path}`, {
      method,
      headers: {
        'PRIVATE-TOKEN': token,
        Accept: 'application/json',
        ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, 'gitlab_unreachable', `Can't reach GitLab at ${baseUrl}`);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body: res.ok ? (body as T) : ((body as T) ?? null), headers: res.headers };
}

// GitLab error message: a string, an object of fields or an array.
const gitlabMessage = (body: unknown) => {
  const m = (body as { message?: unknown; error?: unknown } | null)?.message ?? (body as { error?: unknown } | null)?.error;
  return typeof m === 'string' ? m : m ? JSON.stringify(m) : '';
};

function fail(r: Reply<unknown>, what: string): never {
  if (r.status === 401) throw new HttpError(400, 'gitlab_token_rejected', 'GitLab rejected the project token. Replace it in the project settings.');
  if (r.status === 403) throw new HttpError(403, 'gitlab_forbidden', `The project's GitLab token isn't allowed to ${what}`);
  if (r.status === 404) throw new HttpError(404, 'gitlab_not_found', `GitLab project not found or not accessible: ${what}`);
  const detail = gitlabMessage(r.body);
  throw new HttpError(502, 'gitlab_error', `GitLab couldn't ${what} (${r.status}${detail ? `: ${detail}` : ''})`);
}

// Checks the token: who owns it and, if GitLab provides them, its name, scopes and expiry.
export async function inspectToken(baseUrl: string, token: string) {
  const me = await call<GitlabUser>(baseUrl, token, 'GET', '/user');
  if (me.status === 401 || me.status === 403) {
    throw new HttpError(400, 'invalid_token', 'GitLab rejected this token: it is wrong, expired or revoked');
  }
  if (me.status !== 200 || !me.body) throw new HttpError(502, 'gitlab_error', `GitLab answered ${me.status}`);
  // The endpoint exists only for personal/project/group access tokens; others have no token info.
  const info = await call<GitlabTokenInfo>(baseUrl, token, 'GET', '/personal_access_tokens/self');
  return { user: me.body, token: info.status === 200 ? info.body : null };
}

// GitLab project repo: reading branches, files and comparisons, committing a change set.
export function gitlabRepo(baseUrl: string, token: string, projectId: number): DocsRepo {
  const repo = `/projects/${projectId}/repository`;
  const get = <T>(path: string) => call<T>(baseUrl, token, 'GET', `${repo}${path}`);

  async function branchHead(branch: string): Promise<string | null> {
    const r = await get<{ commit: { id: string } }>(`/branches/${encodeURIComponent(branch)}`);
    if (r.status === 404) {
      // Tell "no branch" from "no project": a project without access also returns 404.
      const project = await call(baseUrl, token, 'GET', `/projects/${projectId}`);
      if (project.status !== 200) fail(project, `open project ${projectId}`);
      return null;
    }
    if (r.status !== 200) fail(r, `read branch ${branch}`);
    return r.body!.commit.id;
  }

  return {
    branchHead,

    async listBranches() {
      const names: string[] = [];
      for (let page = 1; page; ) {
        const r = await get<{ name: string }[]>(`/branches?per_page=100&page=${page}`);
        if (r.status !== 200) fail(r, 'list branches');
        names.push(...r.body!.map((b) => b.name));
        page = Number(r.headers.get('x-next-page')) || 0;
      }
      return names;
    },

    async listFiles(ref) {
      const files: string[] = [];
      for (let page = 1; page; ) {
        const r = await get<{ path: string; type: string }[]>(`/tree?ref=${encodeURIComponent(ref)}&recursive=true&per_page=100&page=${page}`);
        if (r.status !== 200) fail(r, 'list repository files');
        files.push(...r.body!.filter((e) => e.type === 'blob').map((e) => e.path));
        page = Number(r.headers.get('x-next-page')) || 0;
      }
      return files;
    },

    async readFile(file, ref) {
      const r = await call<string>(baseUrl, token, 'GET', `${repo}/files/${encodeURIComponent(file)}/raw?ref=${encodeURIComponent(ref)}`);
      if (r.status !== 200) fail(r, `read ${file}`);
      return typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    },

    async compare(from, to) {
      const r = await get<{ commits: unknown[]; diffs: CompareDiff[] }>(
        `/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&straight=true`,
      );
      if (r.status !== 200) fail(r, 'compare commits');
      return { commits: r.body!.commits.length, diffs: r.body!.diffs };
    },

    async commit(input: CommitInput) {
      const r = await call<{ id: string; web_url?: string }>(baseUrl, token, 'POST', `${repo}/commits`, {
        branch: input.branch,
        ...(input.startFrom ? { start_sha: input.startFrom } : {}),
        commit_message: input.message,
        actions: input.actions,
        author_name: input.authorName,
        author_email: input.authorEmail,
      });
      if (r.status !== 201 && r.status !== 200) fail(r, `push to ${input.branch}`);
      return { id: r.body!.id, url: r.body!.web_url ?? null };
    },

    async createBranch(branch, from) {
      if (await branchHead(branch)) return;
      const r = await call(baseUrl, token, 'POST', `${repo}/branches?branch=${encodeURIComponent(branch)}&ref=${encodeURIComponent(from)}`);
      // 400: the branch was already created.
      if (r.status !== 201 && r.status !== 400) fail(r, `create branch ${branch}`);
    },

    async deleteBranch(branch) {
      if (!(await branchHead(branch))) return;
      const r = await call(baseUrl, token, 'DELETE', `${repo}/branches/${encodeURIComponent(branch)}`);
      // 404: the branch was already deleted.
      if (r.status !== 204 && r.status !== 404) fail(r, `delete branch ${branch}`);
    },
  };
}
