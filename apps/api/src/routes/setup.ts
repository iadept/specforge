import { type SetupStatusDto, setupBody } from '@specforge/shared';
import { sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { hashPassword } from '../auth/password.js';
import { createSession, setSessionCookie } from '../auth/sessions.js';
import type { Db } from '../db/index.js';
import { user } from '../db/schema.js';
import { toMeDto } from '../dto.js';
import { conflict } from '../errors.js';

// Ключ advisory-блокировки: два одновременных запроса не создадут двух первых администраторов.
const SETUP_LOCK = 0x5ef0_0001;

const hasUsers = async (db: Pick<Db, 'select'>) => (await db.select({ id: user.id }).from(user).limit(1)).length > 0;

// Первый запуск: пока в системе нет ни одного пользователя,
// первого администратора можно создать из UI. После этого маршрут закрыт навсегда.
export const setupRoutes: FastifyPluginAsync = async (app) => {
  app.get('/setup', async (): Promise<SetupStatusDto> => ({ needed: !(await hasUsers(app.db)) }));

  app.post('/setup', async (request, reply) => {
    const body = setupBody.parse(request.body);
    const passwordHash = await hashPassword(body.password);
    const created = await app.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`);
      if (await hasUsers(tx)) throw conflict('setup_done', 'The system is already set up. Sign in instead.');
      const [row] = await tx
        .insert(user)
        // Пароль выбран самим администратором, менять его при входе не нужно.
        .values({ email: body.email, name: body.name, passwordHash, isAdmin: true })
        .returning();
      return row!;
    });
    const { token, expiresAt } = await createSession(app.db, created.id, app.config.sessionTtlDays);
    setSessionCookie(reply, token, expiresAt);
    return reply.status(201).send(toMeDto(created));
  });
};
