import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyServerOptions } from 'fastify';
import { eq } from 'drizzle-orm';
import { ZodError } from 'zod';
import { findSessionUser, SESSION_COOKIE } from './auth/sessions.js';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { space, type user } from './db/schema.js';
import { HttpError, notFound, unauthorized } from './errors.js';
import { findUp } from './paths.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { changesetRoutes } from './routes/changesets.js';
import { docRoutes } from './routes/docs.js';
import { gitTokenRoutes } from './routes/git-token.js';
import { mcpRoutes } from './routes/mcp.js';
import { oauthRoutes } from './routes/oauth.js';
import { serverInfoRoutes } from './routes/server-info.js';
import { setupRoutes } from './routes/setup.js';
import { spaceRoutes } from './routes/spaces.js';
import { syncRoutes } from './routes/sync.js';
import { templateRoutes } from './routes/templates.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
  }
  interface FastifyRequest {
    // impersonator — администратор, вошедший под пользователем через «Log in as».
    auth: { sessionId: string; token: string; user: typeof user.$inferSelect; impersonator: typeof user.$inferSelect | null } | null;
  }
}

export async function buildApp(opts: { db: Db; config: Config; logger?: FastifyServerOptions['logger'] }) {
  const app = Fastify({ logger: opts.logger ?? false });
  app.decorate('db', opts.db);
  app.decorate('config', opts.config);
  app.decorateRequest('auth', null);

  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.addHook('onRequest', async (request) => {
    const token = request.cookies[SESSION_COOKIE];
    if (!token) return;
    const found = await findSessionUser(app.db, token);
    if (!found || found.user.status !== 'active') return;
    // Вход «под пользователем» действует, только пока вошедший остаётся активным администратором.
    const imp = found.impersonator;
    if (imp && (!imp.isAdmin || imp.status !== 'active')) return;
    request.auth = { sessionId: found.sessionId, token, user: found.user, impersonator: imp };
  });

  // Проект в адресе — по slug или по id: /api/spaces/payments/tree = /api/spaces/<uuid>/tree.
  // Slug подменяется на id до обработчиков, поэтому дальше маршруты работают только с id.
  app.addHook('preValidation', async (request) => {
    if (!request.routeOptions.url?.startsWith('/api/spaces/:id')) return;
    const params = request.params as { id?: string };
    if (!params.id || UUID.test(params.id)) return;
    // Без входа не подсказываем, какие slug существуют.
    if (!request.auth) throw unauthorized();
    const [found] = await app.db.select({ id: space.id }).from(space).where(eq(space.slug, params.id)).limit(1);
    if (!found) throw notFound('Project not found');
    params.id = found.id;
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.code, message: err.message });
    }
    if (err instanceof ZodError) {
      const message = err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
      return reply.status(400).send({ error: 'validation', message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.status(status).send({ error: (err as { code?: string }).code ?? 'bad_request', message: (err as Error).message });
    }
    request.log.error(err);
    return reply.status(500).send({ error: 'internal', message: 'Internal error' });
  });

  await app.register(
    async (api) => {
      await api.register(setupRoutes);
      await api.register(serverInfoRoutes);
      await api.register(authRoutes);
      await api.register(adminRoutes);
      await api.register(spaceRoutes);
      await api.register(docRoutes);
      await api.register(changesetRoutes);
      await api.register(gitTokenRoutes);
      await api.register(syncRoutes);
      await api.register(templateRoutes);
    },
    { prefix: '/api' },
  );

  // MCP-сервер и вход для него живут вне /api: /mcp, /oauth/*, /.well-known/*.
  await app.register(mcpRoutes);
  await app.register(oauthRoutes);

  // В продакшене API отдаёт собранный фронтенд; маршруты SPA ведут на index.html.
  const webDist = findUp('apps/web/dist');
  if (webDist) {
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/')) return reply.sendFile('index.html');
      return reply.status(404).send({ error: 'not_found', message: 'Not found' });
    });
  }

  return app;
}
