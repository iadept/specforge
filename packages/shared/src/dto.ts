import { z } from 'zod';
import type { ChangesetDto } from './changesets.js';

export const MIN_PASSWORD_LENGTH = 8;

const email = z.string().trim().toLowerCase().email();
const password = z.string().min(MIN_PASSWORD_LENGTH, `At least ${MIN_PASSWORD_LENGTH} characters`).max(256);
const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lowercase Latin letters, digits and hyphens only');


// Where the docs repository lives: GitLab, GitHub, a git folder on the server (inside GIT_LOCAL_ROOT),
// or none: docs live only in Specforge and nothing is synced.
export const GIT_PROVIDERS = ['gitlab', 'github', 'local', 'none'] as const;
export type GitProvider = (typeof GIT_PROVIDERS)[number];
export const gitProviderSchema = z.enum(GIT_PROVIDERS);
export const GIT_PROVIDER_LABELS: Record<GitProvider, string> = { gitlab: 'GitLab', github: 'GitHub', local: 'Local git folder', none: 'None' };
// Hosting URL if the project doesn't set one: gitlab.com and github.com.
export const DEFAULT_GIT_HOSTS = { gitlab: 'https://gitlab.com', github: 'https://github.com' } as const;
// Providers with a hosting address and an access token.
export const isHostedProvider = (provider: GitProvider): provider is keyof typeof DEFAULT_GIT_HOSTS => provider in DEFAULT_GIT_HOSTS;
export const gitHostUrl = (provider: GitProvider, hostUrl: string | null) =>
  isHostedProvider(provider) ? (hostUrl ?? DEFAULT_GIT_HOSTS[provider]) : null;
const hostUrl = z
  .string()
  .trim()
  .url()
  .refine((v) => /^https?:\/\//.test(v), 'Use an http(s) address')
  .transform((v) => v.replace(/\/+$/, ''));

const githubRepo = z
  .string()
  .trim()
  .regex(/^[\w.-]+\/[\w.-]+$/, 'Use the owner/name form, e.g. acme/docs');
// Path relative to GIT_LOCAL_ROOT: no ".." and no leading "/", so it can't escape the root.
const localRepoPath = z
  .string()
  .trim()
  .min(1)
  .refine((v) => !v.startsWith('/') && !v.split(/[\\/]/).includes('..'), 'Use a path relative to the server git root, without ".."');
export const userStatusSchema = z.enum(['active', 'blocked']);

export const loginBody = z.object({
  email,
  password: z.string().min(1),
});
export type LoginBody = z.infer<typeof loginBody>;

// First run: no users in the system yet, the first admin is created in the UI.
export const setupBody = z.object({
  name: z.string().trim().min(1).max(200),
  email,
  password,
});
export type SetupBody = z.infer<typeof setupBody>;
export type SetupStatusDto = { needed: boolean };

// Liveness check for the load balancer and monitoring; no login required.
export type HealthDto = { status: 'ok'; version: string };

// What's enabled on the server: determines which integrations a project can choose.
export type ServerInfoDto = {
  // Specforge version on the server.
  version: string;
  // GIT_LOCAL_ROOT is set: a git folder on the server can be chosen.
  localGit: boolean;
  // SECRETS_KEY is set: GitLab and GitHub tokens can be stored.
  secrets: boolean;
};

export const changePasswordBody = z.object({
  currentPassword: z.string().min(1),
  newPassword: password,
});
export type ChangePasswordBody = z.infer<typeof changePasswordBody>;

export const createUserBody = z.object({
  email,
  name: z.string().trim().min(1).max(200),
  password,
  isAdmin: z.boolean().default(false),
});
export type CreateUserBody = z.input<typeof createUserBody>;

export const updateUserBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    isAdmin: z.boolean(),
    status: userStatusSchema,
    // New password from the admin; the user changes it on login.
    password,
  })
  .partial();
export type UpdateUserBody = z.infer<typeof updateUserBody>;

export const createSpaceBody = z.object({
  name: z.string().trim().min(1).max(200),
  slug,
  gitProvider: gitProviderSchema.default('gitlab'),
  // null means gitlab.com or github.com.
  gitHostUrl: hostUrl.nullable().default(null),
  gitlabProjectId: z.number().int().positive().nullable().default(null),
  githubRepo: githubRepo.nullable().default(null),
  localRepoPath: localRepoPath.nullable().default(null),
  gitUrl: z.string().trim().min(1).nullable().default(null),
  defaultBranch: z.string().trim().min(1).default('main'),
});
export type CreateSpaceBody = z.input<typeof createSpaceBody>;

export const updateSpaceBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    gitProvider: gitProviderSchema,
    gitHostUrl: hostUrl.nullable(),
    gitlabProjectId: z.number().int().positive().nullable(),
    githubRepo: githubRepo.nullable(),
    localRepoPath: localRepoPath.nullable(),
    gitUrl: z.string().trim().min(1).nullable(),
    defaultBranch: z.string().trim().min(1),
    createBranchOnCreate: z.boolean(),
    autoSyncFeatures: z.boolean(),
    deleteBranchOnDone: z.boolean(),
    deleteBranchOnDelete: z.boolean(),
    featureCommitMessage: z.string().trim().min(1).max(500),
    featureDoneCommitMessage: z.string().trim().min(1).max(500),
  })
  .partial();
export type UpdateSpaceBody = z.infer<typeof updateSpaceBody>;

export const userDto = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  isAdmin: z.boolean(),
  status: userStatusSchema,
  mustChangePassword: z.boolean(),
  createdAt: z.string(),
});
export type UserDto = z.infer<typeof userDto>;

export const spaceDto = z.object({
  id: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  gitProvider: gitProviderSchema,
  // GitLab or GitHub project URL (with the default applied); null means a git folder on the server or no git.
  gitHostUrl: z.string().nullable(),
  gitlabProjectId: z.number().nullable(),
  githubRepo: z.string().nullable(),
  localRepoPath: z.string().nullable(),
  gitUrl: z.string().nullable(),
  defaultBranch: z.string(),
  createBranchOnCreate: z.boolean(),
  autoSyncFeatures: z.boolean(),
  deleteBranchOnDone: z.boolean(),
  deleteBranchOnDelete: z.boolean(),
  featureCommitMessage: z.string(),
  featureDoneCommitMessage: z.string(),
});
export type SpaceDto = z.infer<typeof spaceDto>;

// Active user in pick lists (e.g. feature owner).
export type UserSummaryDto = { id: string; name: string; email: string };

export const meDto = z.object({
  user: userDto,
  // Admin logged in as this user via "Log in as"; null means a regular login.
  impersonator: z.object({ id: z.string().uuid(), name: z.string(), email: z.string() }).nullable(),
});
export type MeDto = z.infer<typeof meDto>;

// Project access token for GitLab or GitHub (service account or bot). The token itself is never exposed.
export const connectGitTokenBody = z.object({ token: z.string().trim().min(1).max(1000) });
export type ConnectGitTokenBody = z.infer<typeof connectGitTokenBody>;

export type GitConnectionDto = {
  // Hosting account the token belongs to.
  username: string;
  name: string;
  webUrl: string;
  tokenName: string | null;
  // null means the host didn't report scopes (GitHub fine-grained tokens have none).
  scopes: string[] | null;
  expiresAt: string | null;
  connectedAt: string;
  // Which member added the token.
  addedBy: string | null;
};

export type GitTokenStatusDto = {
  provider: GitProvider;
  hostUrl: string;
  // false means SECRETS_KEY isn't set on the server, so there's nowhere safe to store the token.
  available: boolean;
  connection: GitConnectionDto | null;
};

// Project sync: default branch <-> main.
export type SyncStatusDto = {
  branch: string;
  provider: GitProvider;
  // Whether the repository is set in project settings (GitLab project ID, owner/name on GitHub, folder path).
  configured: boolean;
  // Whether sync is possible: the project has a GitLab/GitHub token, or for a folder, it's allowed on the server.
  connected: boolean;
  lastSyncedSha: string | null;
  lastSyncedAt: string | null;
  // main nodes that differ from git and will go to the branch on sync.
  pendingChanges: number;
  // New commits in the branch; null means unknown (no token, project or previous sync).
  incomingCommits: number | null;
  incomingError: string | null;
  // Sync runs in the background: whether one is running now, and the outcome of the last one (since the server started).
  syncing: boolean;
  lastResult: SyncResultDto | null;
  lastError: ApiError | null;
};

// Push a feature draft to its git branch.
export type FeatureSyncResultDto = {
  branch: string;
  // How many files the commit wrote; 0 means the branch already matches the draft.
  pushed: number;
  // How many files were taken from branch commits into the draft.
  pulled: number;
  commitSha: string | null;
  commitUrl: string | null;
};

export type SyncResultDto = {
  // Commit up to which main now matches git; null means no branch.
  commitSha: string | null;
  // Commit link, if the sync created one.
  commitUrl: string | null;
  // How many files were written to the branch.
  pushed: number;
  imported: string[];
  deleted: string[];
  // Files changed in git but also edited in main: the DB version was kept and pushed to the branch.
  conflicts: string[];
  // Files that couldn't be placed in the tree (path taken by another node).
  skipped: string[];
  // Features created from repository branches that had no feature before (names = branch names).
  newFeatures: string[];
  // Branches that couldn't be turned into a feature, with the reason.
  failedBranches: string[];
};

// Git step after a feature merge: main pushed to the project branch, feature branch deleted (if configured).
// error means the step failed; the merge into main itself is already done.
export type FeatureGitDoneDto = { sync: SyncResultDto | null; deletedBranch: string | null; error: string | null };
// Response to Done: the feature after merging; git is null if the project has no accessible repository.
export type MergeResultDto = ChangesetDto & { git: FeatureGitDoneDto | null };

export type ApiError = { error: string; message: string };
