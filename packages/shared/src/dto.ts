import { z } from 'zod';
import type { ChangesetDto } from './changesets.js';

export const MIN_PASSWORD_LENGTH = 8;

const email = z.string().trim().toLowerCase().email();
const password = z.string().min(MIN_PASSWORD_LENGTH, `At least ${MIN_PASSWORD_LENGTH} characters`).max(256);
const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lowercase Latin letters, digits and hyphens only');


// Где лежит репозиторий документации: GitLab, GitHub или git-папка на сервере (внутри GIT_LOCAL_ROOT).
export const GIT_PROVIDERS = ['gitlab', 'github', 'local'] as const;
export type GitProvider = (typeof GIT_PROVIDERS)[number];
export const gitProviderSchema = z.enum(GIT_PROVIDERS);
export const GIT_PROVIDER_LABELS: Record<GitProvider, string> = { gitlab: 'GitLab', github: 'GitHub', local: 'Local git folder' };
// Адрес хостинга, если в проекте он не задан: gitlab.com и github.com.
export const DEFAULT_GIT_HOSTS = { gitlab: 'https://gitlab.com', github: 'https://github.com' } as const;
export const gitHostUrl = (provider: GitProvider, hostUrl: string | null) =>
  provider === 'local' ? null : (hostUrl ?? DEFAULT_GIT_HOSTS[provider]);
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
// Путь относительно GIT_LOCAL_ROOT: без «..» и без ведущего «/», чтобы не выйти за корень.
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

// Первый запуск: в системе ещё нет пользователей, первого администратора создают в UI.
export const setupBody = z.object({
  name: z.string().trim().min(1).max(200),
  email,
  password,
});
export type SetupBody = z.infer<typeof setupBody>;
export type SetupStatusDto = { needed: boolean };

// Проверка живости для балансировщика и мониторинга; без входа.
export type HealthDto = { status: 'ok'; version: string };

// Что включено на сервере: от этого зависит, какие интеграции можно выбрать в проекте.
export type ServerInfoDto = {
  // Версия Specforge на сервере.
  version: string;
  // Задан GIT_LOCAL_ROOT — можно выбрать git-папку на сервере.
  localGit: boolean;
  // Задан SECRETS_KEY — можно хранить токены GitLab и GitHub.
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
    // Новый пароль от администратора; пользователь сменит его при входе.
    password,
  })
  .partial();
export type UpdateUserBody = z.infer<typeof updateUserBody>;

export const createSpaceBody = z.object({
  name: z.string().trim().min(1).max(200),
  slug,
  gitProvider: gitProviderSchema.default('gitlab'),
  // null — gitlab.com или github.com.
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
  // Адрес GitLab или GitHub проекта (с учётом умолчания); null — git-папка на сервере.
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

// Активный пользователь в списках выбора (например, владелец фичи).
export type UserSummaryDto = { id: string; name: string; email: string };

export const meDto = z.object({
  user: userDto,
  // Администратор, вошедший под этим пользователем через «Log in as»; null — обычный вход.
  impersonator: z.object({ id: z.string().uuid(), name: z.string(), email: z.string() }).nullable(),
});
export type MeDto = z.infer<typeof meDto>;

// Токен доступа проекта к GitLab или GitHub (сервисный аккаунт или бот). Сам токен наружу не отдаётся.
export const connectGitTokenBody = z.object({ token: z.string().trim().min(1).max(1000) });
export type ConnectGitTokenBody = z.infer<typeof connectGitTokenBody>;

export type GitConnectionDto = {
  // Аккаунт хостинга, которому принадлежит токен.
  username: string;
  name: string;
  webUrl: string;
  tokenName: string | null;
  // null — хостинг не сообщил scopes (у fine-grained токенов GitHub их нет).
  scopes: string[] | null;
  expiresAt: string | null;
  connectedAt: string;
  // Кто из участников добавил токен.
  addedBy: string | null;
};

export type GitTokenStatusDto = {
  provider: GitProvider;
  hostUrl: string;
  // false — на сервере не задан SECRETS_KEY, токен негде безопасно хранить.
  available: boolean;
  connection: GitConnectionDto | null;
};

// Синхронизация проекта: ветка по умолчанию ↔ main.
export type SyncStatusDto = {
  branch: string;
  provider: GitProvider;
  // Указан ли репозиторий в настройках проекта (ID проекта GitLab, owner/name на GitHub, путь к папке).
  configured: boolean;
  // Можно ли синхронизироваться: у проекта есть токен GitLab/GitHub, а для папки — она разрешена на сервере.
  connected: boolean;
  lastSyncedSha: string | null;
  lastSyncedAt: string | null;
  // Узлы main, которые отличаются от git и уйдут в ветку при синхронизации.
  pendingChanges: number;
  // Новые коммиты в ветке; null — неизвестно (нет токена, проекта или прошлой синхронизации).
  incomingCommits: number | null;
  incomingError: string | null;
};

// Выгрузка черновика фичи в её ветку git.
export type FeatureSyncResultDto = {
  branch: string;
  // Сколько файлов записано коммитом; 0 — ветка уже совпадает с черновиком.
  pushed: number;
  // Сколько файлов взято из коммитов ветки в черновик.
  pulled: number;
  commitSha: string | null;
  commitUrl: string | null;
};

export type SyncResultDto = {
  // Коммит, до которого main теперь совпадает с git; null — ветки нет.
  commitSha: string | null;
  // Ссылка на коммит, если синхронизация его создала.
  commitUrl: string | null;
  // Сколько файлов записано в ветку.
  pushed: number;
  imported: string[];
  deleted: string[];
  // Файлы, изменённые в git, но правленные и в main: осталась версия БД, она же ушла в ветку.
  conflicts: string[];
  // Файлы, которые не удалось разместить в дереве (путь занят другим узлом).
  skipped: string[];
  // Фичи, созданные из веток репозитория, у которых раньше не было фичи (названия = имена веток).
  newFeatures: string[];
  // Ветки, которые не удалось превратить в фичу, с причиной.
  failedBranches: string[];
};

// Шаг в git после слияния фичи: main выгружен в ветку проекта, ветка фичи удалена (если так настроено).
// error — шаг не удался; само слияние в main при этом уже сделано.
export type FeatureGitDoneDto = { sync: SyncResultDto | null; deletedBranch: string | null; error: string | null };
// Ответ на Done: фича после слияния; git — null, если у проекта нет доступного репозитория.
export type MergeResultDto = ChangesetDto & { git: FeatureGitDoneDto | null };

export type ApiError = { error: string; message: string };
