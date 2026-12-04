import { changePasswordBody, loginBody } from '@specforge/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { checkCredentials } from '../auth/credentials.js';
import { requireUser } from '../auth/guards.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { createSession, deleteSession, deleteUserSessions, SESSION_COOKIE, setSessionCookie } from '../auth/sessions.js';
import { user } from '../db/schema.js';
import { toMeDto } from '../dto.js';
import { HttpError } from '../errors.js';

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.post(
    '/auth/login',
    { config: { rateLimit: { max: app.config.loginRateLimit, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = loginBody.parse(request.body);
      const found = await checkCredentials(app.db, body.email, body.password);
      const { token, expiresAt } = await createSession(app.db, found.id, app.config.sessionTtlDays);
      setSessionCookie(reply, token, expiresAt);
      return toMeDto(found);
    },
  );

  app.post('/auth/logout', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) await deleteSession(app.db, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.status(204).send();
  });

  app.post('/auth/change-password', async (request) => {
    const auth = requireUser(request);
    if (auth.impersonator) throw new HttpError(403, 'impersonating', "You can't change another user's password while logged in as them");
    const body = changePasswordBody.parse(request.body);
    if (!(await verifyPassword(auth.user.passwordHash, body.currentPassword))) {
      throw new HttpError(400, 'invalid_password', 'Current password is incorrect');
    }
    if (body.currentPassword === body.newPassword) {
      throw new HttpError(400, 'same_password', 'New password must differ from the current one');
    }
    const [updated] = await app.db
      .update(user)
      .set({ passwordHash: await hashPassword(body.newPassword), mustChangePassword: false })
      .where(eq(user.id, auth.user.id))
      .returning();
    await deleteUserSessions(app.db, auth.user.id, auth.sessionId);
    return toMeDto(updated!);
  });

  app.get('/me', async (request) => {
    const auth = requireUser(request);
    return toMeDto(auth.user, auth.impersonator);
  });

  // Конец «Log in as»: сессия под пользователем закрывается, администратор получает свою обычную сессию.
  app.post('/auth/stop-impersonating', async (request, reply) => {
    const auth = requireUser(request);
    const admin = auth.impersonator;
    if (!admin) throw new HttpError(400, 'not_impersonating', "You aren't logged in as another user");
    await deleteSession(app.db, auth.token);
    const { token, expiresAt } = await createSession(app.db, admin.id, app.config.sessionTtlDays);
    setSessionCookie(reply, token, expiresAt);
    request.log.info({ adminId: admin.id, userId: auth.user.id }, 'impersonation ended');
    return toMeDto(admin);
  });
};
