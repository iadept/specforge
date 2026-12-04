import { createUserBody, updateUserBody, type UserSummaryDto } from '@specforge/shared';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireUser } from '../auth/guards.js';
import { hashPassword } from '../auth/password.js';
import { createSession, deleteSession, deleteUserSessions, setSessionCookie } from '../auth/sessions.js';
import { isUniqueViolation } from '../db/index.js';
import { user } from '../db/schema.js';
import { toMeDto, toUserDto } from '../dto.js';
import { conflict, forbidden, HttpError, notFound } from '../errors.js';

const idParams = z.object({ id: z.string().uuid() });

export const adminRoutes: FastifyPluginAsync = async (app) => {
  // Активные пользователи для выбора (владелец фичи): видны всем, без статусов и прав.
  app.get('/users', async (request): Promise<UserSummaryDto[]> => {
    requireUser(request);
    return app.db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(eq(user.status, 'active')).orderBy(asc(user.name));
  });

  app.get('/admin/users', async (request) => {
    requireAdmin(request);
    const users = await app.db.select().from(user).orderBy(asc(user.email));
    return users.map(toUserDto);
  });

  app.post('/admin/users', async (request, reply) => {
    requireAdmin(request);
    const body = createUserBody.parse(request.body);
    try {
      const [created] = await app.db
        .insert(user)
        .values({
          email: body.email,
          name: body.name,
          passwordHash: await hashPassword(body.password),
          isAdmin: body.isAdmin,
          // Пароль задал администратор — пользователь сменит его при первом входе.
          mustChangePassword: true,
        })
        .returning();
      return reply.status(201).send(toUserDto(created!));
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('email_taken', 'A user with this email already exists');
      throw err;
    }
  });

  app.patch('/admin/users/:id', async (request) => {
    const auth = requireAdmin(request);
    const { id } = idParams.parse(request.params);
    const body = updateUserBody.parse(request.body);

    const [target] = await app.db.select().from(user).where(eq(user.id, id)).limit(1);
    if (!target) throw notFound('User not found');

    const losesAdmin =
      target.isAdmin && target.status === 'active' && (body.isAdmin === false || body.status === 'blocked');
    if (losesAdmin) {
      if (id === auth.user.id && body.status === 'blocked') {
        throw new HttpError(400, 'cannot_block_self', 'You can\'t block yourself');
      }
      const [otherAdmin] = await app.db
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.isAdmin, true), eq(user.status, 'active'), ne(user.id, id)))
        .limit(1);
      if (!otherAdmin) throw conflict('last_admin', 'Can\'t remove the last active admin');
    }

    const changes = {
      name: body.name,
      isAdmin: body.isAdmin,
      status: body.status,
      ...(body.password ? { passwordHash: await hashPassword(body.password), mustChangePassword: true } : {}),
    };
    if (Object.values(changes).every((v) => v === undefined)) return toUserDto(target);

    const [updated] = await app.db.update(user).set(changes).where(eq(user.id, id)).returning();

    if (body.status === 'blocked' || body.password) await deleteUserSessions(app.db, id);
    return toUserDto(updated!);
  });

  // «Log in as»: администратор входит под пользователем, чтобы увидеть систему его глазами.
  // Под другим администратором войти нельзя — иначе по журналу не понять, кто что сделал.
  app.post('/admin/users/:id/impersonate', async (request, reply) => {
    const auth = requireAdmin(request);
    const { id } = idParams.parse(request.params);
    if (id === auth.user.id) throw new HttpError(400, 'cannot_impersonate_self', "You're already logged in as yourself");
    const [target] = await app.db.select().from(user).where(eq(user.id, id)).limit(1);
    if (!target) throw notFound('User not found');
    if (target.isAdmin) throw forbidden("You can't log in as another administrator");
    if (target.status !== 'active') throw new HttpError(400, 'user_blocked', "You can't log in as a blocked user");

    // Своя сессия администратора закрывается: вернуться можно кнопкой в баннере, она откроет новую.
    await deleteSession(app.db, auth.token);
    const { token, expiresAt } = await createSession(app.db, target.id, app.config.sessionTtlDays, auth.user.id);
    setSessionCookie(reply, token, expiresAt);
    request.log.info({ adminId: auth.user.id, userId: target.id }, 'impersonation started');
    return toMeDto(target, auth.user);
  });
};
