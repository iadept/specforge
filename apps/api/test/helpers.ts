import type { ApiError, SyncStatusDto } from '@specforge/shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth/password.js';
import { SESSION_COOKIE } from '../src/auth/sessions.js';
import { type Config, loadEnvFile } from '../src/config.js';
import { createDb, type Db } from '../src/db/index.js';
import { user } from '../src/db/schema.js';
import { allBackgroundSyncsDone } from '../src/docs/feature-sync.js';
import { allProjectSyncsDone } from '../src/sync/background.js';

loadEnvFile();

export const testConfig: Config = {
  databaseUrl: process.env.TEST_DATABASE_URL!,
  sessionTtlDays: 1,
  cookieSecure: false,
  loginRateLimit: 10_000,
  port: 0,
  secretsKey: Buffer.alloc(32, 7),
};

export const PASSWORD = 'correct-horse-1';

// Starts the app on the test DB and clears tables before each test.
// overrides is evaluated in beforeAll, so it can refer to things started earlier (fake GitLab).
export function setupApp(overrides: () => Partial<Config> = () => ({})) {
  const ctx = {} as { app: FastifyInstance; db: Db };
  let close: () => Promise<void>;

  beforeAll(async () => {
    const created = createDb(testConfig.databaseUrl);
    close = created.close;
    ctx.db = created.db;
    ctx.app = await buildApp({ db: ctx.db, config: { ...testConfig, ...overrides() } });
  });

  beforeEach(async () => {
    // Auto sync of the previous test may still be writing: let it finish before the tables are cleared.
    await allBackgroundSyncsDone();
    await allProjectSyncsDone();
    const rows = await ctx.db.execute<{ tablename: string }>(
      sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    const tables = rows.map((r) => `"${r.tablename}"`).join(', ');
    await ctx.db.execute(sql.raw(`TRUNCATE ${tables} CASCADE`));
  });

  afterAll(async () => {
    await allBackgroundSyncsDone();
    await allProjectSyncsDone();
    await ctx.app.close();
    await close();
  });

  return ctx;
}

export async function createUser(
  db: Db,
  values: { email: string; isAdmin?: boolean; mustChangePassword?: boolean; status?: 'active' | 'blocked' },
) {
  const [created] = await db
    .insert(user)
    .values({
      email: values.email,
      name: values.email.split('@')[0]!,
      passwordHash: await hashPassword(PASSWORD),
      isAdmin: values.isAdmin ?? false,
      mustChangePassword: values.mustChangePassword ?? false,
      status: values.status ?? 'active',
    })
    .returning();
  return created!;
}

export function sessionCookie(res: LightMyRequestResponse) {
  const c = res.cookies.find((c) => c.name === SESSION_COOKIE);
  if (!c) throw new Error(`No session cookie in response ${res.statusCode}: ${res.body}`);
  return c.value;
}

export async function login(app: FastifyInstance, email: string, password = PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  return sessionCookie(res);
}

// Client with a session cookie for app.inject.
export function client(app: FastifyInstance, token: string) {
  const request = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, payload: payload as object, cookies: { [SESSION_COOKIE]: token } });
  return {
    get: (url: string) => request('GET', url),
    post: (url: string, payload?: unknown) => request('POST', url, payload ?? {}),
    put: (url: string, payload?: unknown) => request('PUT', url, payload ?? {}),
    patch: (url: string, payload?: unknown) => request('PATCH', url, payload ?? {}),
    delete: (url: string) => request('DELETE', url),
  };
}

// Project Sync runs in the background: starts it, waits for it to end and returns its outcome from the status.
// A refusal before the start (no repo or token) comes as the response itself.
export async function syncProject(api: ReturnType<typeof client>, base: string) {
  const res = await api.post(`${base}/sync`);
  if (res.statusCode !== 200) return { statusCode: res.statusCode, ...(res.json() as ApiError) };
  await allProjectSyncsDone();
  const status = (await api.get(`${base}/sync`)).json() as SyncStatusDto;
  return status.lastError ? { statusCode: 200, ...status.lastError } : { statusCode: 200, ...status.lastResult!, error: undefined };
}
