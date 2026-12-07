import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { CHANGE_OPS, CHANGESET_STATUSES, FEATURE_EVENT_KINDS, GIT_PROVIDERS } from '@specforge/shared';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const nodeKind = pgEnum('node_kind', ['folder', 'doc']);
export const changesetStatus = pgEnum('changeset_status', CHANGESET_STATUSES);
export const changeOp = pgEnum('change_op', CHANGE_OPS);
export const featureEventKind = pgEnum('feature_event_kind', FEATURE_EVENT_KINDS);
export const rejectedChangeStatus = pgEnum('rejected_change_status', ['pending', 'accepted', 'dismissed']);
export const userStatus = pgEnum('user_status', ['active', 'blocked']);
export const tokenKind = pgEnum('token_kind', ['personal', 'agent']);
export const reviewVerdict = pgEnum('review_verdict', ['approve', 'request_changes']);
export const gitProvider = pgEnum('git_provider', GIT_PROVIDERS);

// --- Пользователи и доступ ---

export const user = pgTable(
  'user',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    isAdmin: boolean('is_admin').notNull().default(false),
    status: userStatus('status').notNull().default('active'),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    gitlabUserId: integer('gitlab_user_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('user_email_lower_idx').on(sql`lower(${t.email})`)],
);

export const session = pgTable(
  'session',
  {
    // sha256 токена из cookie; сам токен в БД не хранится.
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    // Администратор, вошедший под этим пользователем («Log in as»); null — обычный вход.
    impersonatorId: uuid('impersonator_id').references((): AnyPgColumn => user.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [index('session_user_idx').on(t.userId)],
);

// --- OAuth для MCP-клиентов: вход логином и паролем в браузере ---

export const oauthClient = pgTable('oauth_client', {
  // Выдаётся при динамической регистрации клиента (RFC 7591).
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').array().notNull(),
  createdAt: createdAt(),
});

export const oauthCode = pgTable('oauth_code', {
  // sha256 кода; одноразовый, удаляется при обмене на токен.
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => oauthClient.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const oauthToken = pgTable(
  'oauth_token',
  {
    // sha256 токена; сам токен в БД не хранится.
    tokenHash: text('token_hash').primaryKey(),
    kind: text('kind', { enum: ['access', 'refresh'] }).notNull(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('oauth_token_user_idx').on(t.userId)],
);

// --- Проекты и дерево ---

export const space = pgTable('space', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  gitProvider: gitProvider('git_provider').notNull().default('gitlab'),
  // Адрес GitLab или GitHub (Enterprise); null — gitlab.com или github.com.
  gitHostUrl: text('git_host_url'),
  gitlabProjectId: integer('gitlab_project_id'),
  // «owner/name» на GitHub.
  githubRepo: text('github_repo'),
  // Путь к git-репозиторию относительно GIT_LOCAL_ROOT.
  localRepoPath: text('local_repo_path'),
  gitUrl: text('git_url'),
  defaultBranch: text('default_branch').notNull().default('main'),
  // Новая фича сразу получает ветку в git; иначе ветку создаст первая выгрузка.
  createBranchOnCreate: boolean('create_branch_on_create').notNull().default(true),
  // Правка черновика фичи сразу выгружается в её ветку git.
  autoSyncFeatures: boolean('auto_sync_features').notNull().default(true),
  // Ветка фичи удаляется в git после Done и при удалении фичи.
  deleteBranchOnDone: boolean('delete_branch_on_done').notNull().default(true),
  deleteBranchOnDelete: boolean('delete_branch_on_delete').notNull().default(true),
  // Сообщение коммитов фичи в её ветку; $name — название фичи.
  featureCommitMessage: text('feature_commit_message').notNull().default('Feature: $name'),
  // Сообщение коммита main в ветку проекта по Done; $name — название фичи.
  featureDoneCommitMessage: text('feature_done_commit_message').notNull().default('$name'),
  createdAt: createdAt(),
});

// Токен доступа проекта к GitLab или GitHub. Отдельно от space, чтобы секрет не читался вместе с проектом.
export const spaceGitToken = pgTable('space_git_token', {
  spaceId: uuid('space_id')
    .primaryKey()
    .references(() => space.id, { onDelete: 'cascade' }),
  // Зашифрован SECRETS_KEY, см. secrets.ts.
  tokenEncrypted: text('token_encrypted').notNull(),
  // Аккаунт хостинга, которому принадлежит токен.
  username: text('username').notNull(),
  name: text('name').notNull(),
  webUrl: text('web_url').notNull(),
  tokenName: text('token_name'),
  // null — хостинг не сообщил scopes.
  scopes: text('scopes').array(),
  expiresAt: text('expires_at'),
  addedBy: uuid('added_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

// Шаблон проекта: готовый Markdown, который редактор вставляет в позицию курсора.
export const template = pgTable(
  'template',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => space.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    body: text('body').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('template_space_idx').on(t.spaceId)],
);

export const apiToken = pgTable('api_token', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  spaceId: uuid('space_id').references(() => space.id, { onDelete: 'cascade' }),
  kind: tokenKind('kind').notNull(),
  scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
  tokenHash: text('token_hash').notNull().unique(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: createdAt(),
});

export const node = pgTable(
  'node',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => space.id, { onDelete: 'cascade' }),
    kind: nodeKind('kind').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('node_space_idx').on(t.spaceId)],
);

export const blob = pgTable('blob', {
  sha256: text('sha256').primaryKey(),
  body: text('body').notNull(),
});

export const nodeVersion = pgTable(
  'node_version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => node.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id').references(() => node.id),
    // Имя файла без расширения — оно же имя узла; отдельного заголовка нет.
    slug: text('slug').notNull(),
    sortKey: text('sort_key').notNull(),
    blobSha: text('blob_sha').references(() => blob.sha256),
    meta: jsonb('meta').notNull().default({}),
    // null — внешний автор из git, не сопоставленный с пользователем.
    authorId: uuid('author_id').references(() => user.id),
    // Черновик, в котором создана версия; null — правка main.
    changesetId: uuid('changeset_id').references((): AnyPgColumn => changeset.id),
    createdAt: createdAt(),
  },
  (t) => [index('node_version_node_idx').on(t.nodeId)],
);

export const snapshot = pgTable(
  'snapshot',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => space.id, { onDelete: 'cascade' }),
    parentSnapshotId: uuid('parent_snapshot_id').references((): AnyPgColumn => snapshot.id),
    gitSha: text('git_sha'),
    authorId: uuid('author_id').references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [index('snapshot_space_idx').on(t.spaceId, t.createdAt)],
);

export const snapshotEntry = pgTable(
  'snapshot_entry',
  {
    snapshotId: uuid('snapshot_id')
      .notNull()
      .references(() => snapshot.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => node.id, { onDelete: 'cascade' }),
    nodeVersionId: uuid('node_version_id')
      .notNull()
      .references(() => nodeVersion.id),
  },
  (t) => [primaryKey({ columns: [t.snapshotId, t.nodeId] })],
);

// Рабочее состояние main: последний снимок плюс сохранённые в UI, но ещё не выгруженные правки.
// Удалённые узлы отсюда убираются; их история остаётся в node_version.
export const nodeCurrent = pgTable(
  'node_current',
  {
    nodeId: uuid('node_id')
      .primaryKey()
      .references(() => node.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => space.id, { onDelete: 'cascade' }),
    nodeVersionId: uuid('node_version_id')
      .notNull()
      .references(() => nodeVersion.id),
    // Путь из slug предков без расширения: «payments/card».
    path: text('path').notNull(),
    search: tsvector('search'),
  },
  (t) => [
    uniqueIndex('node_current_path_idx').on(t.spaceId, t.path),
    index('node_current_search_idx').using('gin', t.search),
  ],
);

// --- Черновики фич ---

export const changeset = pgTable(
  'changeset',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => space.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    // Описание фичи в Markdown: что и зачем меняется.
    description: text('description').notNull().default(''),
    status: changesetStatus('status').notNull().default('draft'),
    baseSnapshotId: uuid('base_snapshot_id').references(() => snapshot.id),
    codeRepoUrl: text('code_repo_url'),
    gitBranch: text('git_branch'),
    headGitSha: text('head_git_sha'),
    // Когда черновик последний раз выгружали в ветку фичи; правка после этого момента — «есть изменения».
    gitSyncedAt: timestamp('git_synced_at', { withTimezone: true }),
    ticketUrl: text('ticket_url'),
    authorId: uuid('author_id').references(() => user.id),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('changeset_space_idx').on(t.spaceId, t.status)],
);

// История фичи: создание, правки документов, смена статуса и владельца, обновление от main, слияние.
export const changesetEvent = pgTable(
  'changeset_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    changesetId: uuid('changeset_id')
      .notNull()
      .references(() => changeset.id, { onDelete: 'cascade' }),
    kind: featureEventKind('kind').notNull(),
    actorId: uuid('actor_id').references(() => user.id, { onDelete: 'set null' }),
    nodeId: uuid('node_id').references(() => node.id, { onDelete: 'set null' }),
    versionId: uuid('version_id').references(() => nodeVersion.id, { onDelete: 'set null' }),
    // Заголовок и путь документа на момент события, было/стало, число затронутых документов.
    data: jsonb('data').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('changeset_event_changeset_idx').on(t.changesetId, t.createdAt)],
);

export const changesetChange = pgTable(
  'changeset_change',
  {
    changesetId: uuid('changeset_id')
      .notNull()
      .references(() => changeset.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => node.id, { onDelete: 'cascade' }),
    op: changeOp('op').notNull(),
    baseVersionId: uuid('base_version_id').references(() => nodeVersion.id),
    newVersionId: uuid('new_version_id').references(() => nodeVersion.id),
  },
  (t) => [primaryKey({ columns: [t.changesetId, t.nodeId] })],
);

export const rejectedChange = pgTable('rejected_change', {
  id: uuid('id').primaryKey().defaultRandom(),
  changesetId: uuid('changeset_id')
    .notNull()
    .references(() => changeset.id, { onDelete: 'cascade' }),
  nodeId: uuid('node_id')
    .notNull()
    .references(() => node.id, { onDelete: 'cascade' }),
  gitSha: text('git_sha').notNull(),
  blobSha: text('blob_sha')
    .notNull()
    .references(() => blob.sha256),
  status: rejectedChangeStatus('status').notNull().default('pending'),
  createdAt: createdAt(),
});

export const changesetReview = pgTable('changeset_review', {
  id: uuid('id').primaryKey().defaultRandom(),
  changesetId: uuid('changeset_id')
    .notNull()
    .references(() => changeset.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  verdict: reviewVerdict('verdict').notNull(),
  createdAt: createdAt(),
});

export const comment = pgTable(
  'comment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    changesetId: uuid('changeset_id')
      .notNull()
      .references(() => changeset.id, { onDelete: 'cascade' }),
    nodeId: uuid('node_id')
      .notNull()
      .references(() => node.id, { onDelete: 'cascade' }),
    anchor: jsonb('anchor'),
    authorId: uuid('author_id').references(() => user.id),
    body: text('body').notNull(),
    createdAt: createdAt(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (t) => [index('comment_changeset_idx').on(t.changesetId, t.nodeId)],
);

// --- Синхронизация ---

export const syncState = pgTable(
  'sync_state',
  {
    spaceId: uuid('space_id')
      .notNull()
      .references(() => space.id, { onDelete: 'cascade' }),
    branch: text('branch').notNull(),
    lastSyncedSha: text('last_synced_sha'),
    ignored: boolean('ignored').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.branch] })],
);
