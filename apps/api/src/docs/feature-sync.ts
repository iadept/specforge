import { type FeatureSyncResultDto, slugify } from '@specforge/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { changeset, space } from '../db/schema.js';
import { conflict, HttpError } from '../errors.js';
import { fillDraft } from '../sync/branches.js';
import { managedFile } from '../sync/files.js';
import type { CommitAction, DocsRepo } from '../sync/repo.js';
import { featureDiff } from './diff.js';
import { type ChangesetRow, featureScope } from './feature.js';

type Author = { id: string; name: string; email: string };

// Push the draft to branch <slug> (feature name): one commit with files that differ from the branch.
// A new branch starts from the tip of the project's default branch. Nothing is pulled back from the branch into the draft yet.
export async function syncFeature(db: Db, cs: ChangesetRow, repo: DocsRepo, author: Author): Promise<FeatureSyncResultDto> {
  const [s] = await db.select({ defaultBranch: space.defaultBranch, commitMessage: space.featureCommitMessage }).from(space).where(eq(space.id, cs.spaceId));
  const branch = cs.gitBranch ?? featureBranchName(cs, s!.defaultBranch);

  const head = await repo.branchHead(branch);
  const startFrom = head ? undefined : ((await repo.branchHead(s!.defaultBranch)) ?? undefined);
  const baseRef = head ?? startFrom;
  if (!baseRef) throw conflict('no_base_commit', `Branch ${s!.defaultBranch} has no commits yet: sync the project first`);

  // Commits added to the branch bypassing Specforge go into the draft first. If a document changed on both sides,
  // git wins; previous document versions remain in its history.
  let pulled = 0;
  if (head && cs.headGitSha && head !== cs.headGitSha) {
    try {
      pulled = await fillDraft(repo, featureScope(db, cs), cs.headGitSha, head, author.id);
    } catch (err) {
      // The previous commit is gone from git (branch rewritten): nothing to compare with, push proceeds as before.
      if (!(err instanceof HttpError)) throw err;
    }
  }

  const existing = new Set((await repo.listFiles(baseRef)).filter((f) => managedFile(f)));
  const actions: CommitAction[] = [];
  for (const d of await featureDiff(db, cs)) {
    if (d.oldFile && d.oldFile !== d.newFile && existing.has(d.oldFile)) actions.push({ action: 'delete', file_path: d.oldFile });
    if (!d.newFile) continue;
    if (!existing.has(d.newFile)) {
      actions.push({ action: 'create', file_path: d.newFile, content: d.newText });
    } else if ((await repo.readFile(d.newFile, baseRef)) !== d.newText) {
      actions.push({ action: 'update', file_path: d.newFile, content: d.newText });
    }
  }

  if (!actions.length) {
    if (head) await db.update(changeset).set({ gitBranch: branch, headGitSha: head, gitSyncedAt: new Date() }).where(eq(changeset.id, cs.id));
    return { branch, pushed: 0, pulled, commitSha: head, commitUrl: null };
  }
  const commit = await repo.commit({
    branch,
    message: commitMessage(s!.commitMessage, cs.title),
    actions,
    authorName: author.name,
    authorEmail: author.email,
    startFrom,
  });
  await db.update(changeset).set({ gitBranch: branch, headGitSha: commit.id, gitSyncedAt: new Date() }).where(eq(changeset.id, cs.id));
  return { branch, pushed: actions.length, pulled, commitSha: commit.id, commitUrl: commit.url };
}

// Commit message from project settings: $name is the feature name.
export const commitMessage = (template: string, title: string) => template.replaceAll('$name', () => title);

// Branch name is the slug of the feature name. A feature can't take the project's default branch: then the id is appended.
export function featureBranchName(cs: Pick<ChangesetRow, 'id' | 'title'>, defaultBranch: string) {
  const slug = slugify(cs.title);
  if (!slug) return cs.id.slice(0, 8);
  return slug === defaultBranch ? `${slug}-${cs.id.slice(0, 8)}` : slug;
}

// New feature branch: from the tip of the project's default branch, with no commits. No commits on the main branch means no branch,
// the first push will create it.
export async function createFeatureBranch(db: Db, cs: ChangesetRow, repo: DocsRepo) {
  const [s] = await db.select({ defaultBranch: space.defaultBranch }).from(space).where(eq(space.id, cs.spaceId));
  const from = await repo.branchHead(s!.defaultBranch);
  if (!from) return null;
  const branch = featureBranchName(cs, s!.defaultBranch);
  await repo.createBranch(branch, from);
  await db.update(changeset).set({ gitBranch: branch, headGitSha: from, gitSyncedAt: new Date() }).where(eq(changeset.id, cs.id));
  return branch;
}

// Feature renamed: the branch gets a name from the new title (new branch on the same commit, old one deleted).
// No branch, name unchanged or new name already taken in git: does nothing. Returns the new branch name.
export async function renameFeatureBranch(db: Db, cs: ChangesetRow, title: string, repo: DocsRepo) {
  if (!cs.gitBranch) return null;
  const [s] = await db.select({ defaultBranch: space.defaultBranch }).from(space).where(eq(space.id, cs.spaceId));
  const branch = featureBranchName({ id: cs.id, title }, s!.defaultBranch);
  if (branch === cs.gitBranch) return null;
  const head = await repo.branchHead(cs.gitBranch);
  // Branch deleted in git: the next push will create it under the new name.
  if (head) {
    // Name taken by another branch: the feature stays on the old one.
    if (await repo.branchHead(branch)) return null;
    await repo.createBranch(branch, head);
    await repo.deleteBranch(cs.gitBranch);
  }
  await db.update(changeset).set({ gitBranch: head ? branch : null }).where(eq(changeset.id, cs.id));
  return branch;
}

// Feature branch no longer needed: deleted in git and forgotten by the feature.
export async function deleteFeatureBranch(db: Db, cs: ChangesetRow, repo: DocsRepo) {
  if (!cs.gitBranch) return null;
  await repo.deleteBranch(cs.gitBranch);
  await db.update(changeset).set({ gitBranch: null }).where(eq(changeset.id, cs.id));
  return cs.gitBranch;
}

// Auto sync runs in the background: the edit is answered right away and pushed to git afterwards.
// One sync per feature at a time; edits made while it runs trigger one more run. Kept in memory of this API process.
const background = new Map<string, { again: boolean; done: Promise<void> }>();

export const isSyncing = (changesetId: string) => background.has(changesetId);

export function syncInBackground(changesetId: string, run: () => Promise<void>, onError: (err: unknown) => void) {
  const running = background.get(changesetId);
  if (running) {
    running.again = true;
    return;
  }
  const state = { again: true, done: Promise.resolve() };
  background.set(changesetId, state);
  state.done = (async () => {
    while (state.again) {
      state.again = false;
      try {
        await run();
      } catch (err) {
        onError(err);
      }
    }
    // Same tick as the last check of `again`: a new edit either got into the loop or starts a new run.
    background.delete(changesetId);
  })();
}

// Manual git steps of a feature (Sync, Done, rename, branch deletion) wait for its background sync,
// so they don't race with its commit.
export async function backgroundSyncDone(changesetId: string) {
  await background.get(changesetId)?.done;
}

export async function allBackgroundSyncsDone() {
  await Promise.all([...background.values()].map((s) => s.done));
}
