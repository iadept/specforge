import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { conflict, HttpError } from './errors.js';
import type { CompareDiff, DocsRepo } from './sync/repo.js';

// Git repo in a folder on the server (bare or regular) via the system git CLI.
// A commit is built with plumbing commands in a temporary index: it doesn't touch the working copy,
// and the branch is moved by update-ref with a check of the old value, like a push without force.

const ZERO = '0000000000000000000000000000000000000000';
const MAX_BUFFER = 256 * 1024 * 1024;
const COMMITTER = { GIT_COMMITTER_NAME: 'Specforge', GIT_COMMITTER_EMAIL: 'specforge@localhost' };

type Run = { stdout: string; code: number; stderr: string };

function run(cwd: string, args: string[], opts: { input?: string; env?: Record<string, string> } = {}): Promise<Run> {
  return new Promise((done, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, maxBuffer: MAX_BUFFER, env: { ...process.env, ...opts.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          return reject(new HttpError(500, 'git_missing', 'git is not installed on the server'));
        }
        const code = err ? Number((err as { code?: unknown }).code) || 1 : 0;
        done({ stdout, stderr, code });
      },
    );
    if (opts.input !== undefined) child.stdin!.end(opts.input);
  });
}

async function git(cwd: string, args: string[], opts?: { input?: string; env?: Record<string, string> }) {
  const r = await run(cwd, args, opts);
  if (r.code !== 0) throw new HttpError(502, 'git_error', `git ${args[0]} failed: ${r.stderr.trim() || `exit ${r.code}`}`);
  return r.stdout;
}

// Project path inside GIT_LOCAL_ROOT; escaping the root isn't allowed.
export function localRepoDir(root: string, repoPath: string) {
  const dir = resolve(root, repoPath);
  const rel = relative(root, dir);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new HttpError(400, 'local_repo_outside_root', 'The repository path must stay inside the server git root');
  return dir;
}

const zsplit = (out: string) => out.split('\0').filter(Boolean);

// Working copies where the branch is checked out: they must be brought up to the new commit.
async function checkedOutIn(dir: string, branch: string) {
  const out = await git(dir, ['worktree', 'list', '--porcelain']);
  const trees: string[] = [];
  let path = '';
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
    if (line === `branch refs/heads/${branch}`) trees.push(path);
  }
  return trees;
}

export function localRepo(dir: string): DocsRepo {
  let checked = false;
  const notFound = () => new HttpError(404, 'local_repo_not_found', `No git repository at ${dir}`);
  const open = async () => {
    if (checked) return;
    // Without the folder execFile fails with the same ENOENT as without git, so the folder is checked separately.
    const found = await stat(dir).catch(() => null);
    if (!found?.isDirectory()) throw notFound();
    if ((await run(dir, ['rev-parse', '--git-dir'])).code !== 0) throw notFound();
    checked = true;
  };

  const branchHead = async (branch: string) => {
    await open();
    const r = await run(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
    return r.code === 0 ? r.stdout.trim() : null;
  };

  return {
    branchHead,

    async listBranches() {
      await open();
      return (await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/heads/'])).split('\n').filter(Boolean).map((r) => r.slice('refs/heads/'.length));
    },

    async listFiles(ref) {
      await open();
      return zsplit(await git(dir, ['ls-tree', '-r', '-z', '--name-only', ref]));
    },

    async readFile(file, ref) {
      await open();
      return git(dir, ['cat-file', 'blob', `${ref}:${file}`]);
    },

    async compare(from, to) {
      await open();
      const count = Number((await git(dir, ['rev-list', '--count', `${from}..${to}`])).trim());
      // -z --name-status: "status\0path\0" pairs; renames are off, as with the other hostings.
      const parts = zsplit(await git(dir, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', from, to]));
      const diffs: CompareDiff[] = [];
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const status = parts[i]!;
        const path = parts[i + 1]!;
        diffs.push({ old_path: path, new_path: path, new_file: status === 'A', deleted_file: status === 'D', renamed_file: false });
      }
      return { commits: count, diffs };
    },

    async commit(input) {
      await open();
      const head = await branchHead(input.branch);
      const tmp = await mkdtemp(join(tmpdir(), 'specforge-index-'));
      try {
        const env = { GIT_INDEX_FILE: join(tmp, 'index') };
        // A new branch starts at startFrom, or from an empty tree without it.
        const base = head ?? input.startFrom ?? null;
        await git(dir, base ? ['read-tree', base] : ['read-tree', '--empty'], { env });
        const lines: string[] = [];
        const remove = (path: string) => lines.push(`0 ${ZERO}\t${path}`);
        for (const a of input.actions) {
          if (a.action === 'delete') remove(a.file_path);
          else {
            if (a.action === 'move' && a.previous_path) remove(a.previous_path);
            const sha = (await git(dir, ['hash-object', '-w', '--stdin'], { input: a.content ?? '' })).trim();
            lines.push(`100644 ${sha}\t${a.file_path}`);
          }
        }
        await git(dir, ['update-index', '-z', '--index-info'], { env, input: lines.map((l) => `${l}\0`).join('') });
        const tree = (await git(dir, ['write-tree'], { env })).trim();
        const sha = (
          await git(dir, ['commit-tree', tree, ...(base ? ['-p', base] : []), '-F', '-'], {
            input: input.message,
            env: { GIT_AUTHOR_NAME: input.authorName, GIT_AUTHOR_EMAIL: input.authorEmail, ...COMMITTER },
          })
        ).trim();

        const worktrees = await checkedOutIn(dir, input.branch);
        if (!worktrees.length) {
          const moved = await run(dir, ['update-ref', `refs/heads/${input.branch}`, sha, head ?? ZERO]);
          if (moved.code !== 0) throw conflict('branch_moved', `Branch ${input.branch} changed during sync, try again`);
        } else {
          // The branch is checked out in a working copy: fast-forward moves both the branch and the files, keeping uncommitted edits
          // in other files. If the branch moved ahead or edits get in the way, nothing changes.
          for (const wt of worktrees) {
            // Empty branch of a fresh `git init` with no commit yet: rev-parse returns nothing.
            const at = (await run(wt, ['rev-parse', '--verify', '--quiet', 'HEAD'])).stdout.trim();
            if (at !== (head ?? '')) throw conflict('branch_moved', `Branch ${input.branch} changed during sync, try again`);
            const ff = await run(wt, ['merge', '--ff-only', '--quiet', sha], { env: COMMITTER });
            if (ff.code !== 0) {
              throw conflict('worktree_dirty', `Can't update the checked-out copy at ${wt}: ${ff.stderr.trim() || 'local changes are in the way'}`);
            }
          }
        }
        return { id: sha, url: null };
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    },

    async createBranch(branch, from) {
      if (await branchHead(branch)) return;
      await git(dir, ['update-ref', `refs/heads/${branch}`, from, ZERO]);
    },

    async deleteBranch(branch) {
      const head = await branchHead(branch);
      if (!head) return;
      const worktrees = await checkedOutIn(dir, branch);
      if (worktrees.length) throw conflict('branch_checked_out', `Branch ${branch} is checked out at ${worktrees.join(', ')} and can't be deleted`);
      // With a check of the old value: don't delete a branch someone has already committed to.
      const removed = await run(dir, ['update-ref', '-d', `refs/heads/${branch}`, head]);
      if (removed.code !== 0) throw conflict('branch_moved', `Branch ${branch} changed while deleting it, try again`);
    },
  };
}
