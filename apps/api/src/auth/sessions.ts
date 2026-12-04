import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyReply } from 'fastify';
import type { Db } from '../db/index.js';
import { session, user } from '../db/schema.js';

export const SESSION_COOKIE = 'sf_session';
// Вход администратора под другим пользователем живёт недолго.
export const IMPERSONATION_TTL_HOURS = 4;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(db: Db, userId: string, ttlDays: number, impersonatorId: string | null = null) {
  const token = randomBytes(32).toString('base64url');
  const ttlMs = impersonatorId ? IMPERSONATION_TTL_HOURS * 60 * 60 * 1000 : ttlDays * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs);
  await db.insert(session).values({ id: hashToken(token), userId, expiresAt, impersonatorId });
  return { token, expiresAt };
}

export function setSessionCookie(reply: FastifyReply, token: string, expires: Date) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: reply.server.config.cookieSecure,
    expires,
  });
}

const impersonator = alias(user, 'impersonator');

// Пользователь сессии и, если это «Log in as», администратор, который вошёл под ним.
export async function findSessionUser(db: Db, token: string) {
  const [row] = await db
    .select({ sessionId: session.id, user, impersonator })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .leftJoin(impersonator, eq(impersonator.id, session.impersonatorId))
    .where(and(eq(session.id, hashToken(token)), gt(session.expiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

export async function deleteSession(db: Db, token: string) {
  await db.delete(session).where(eq(session.id, hashToken(token)));
}

export async function deleteUserSessions(db: Db, userId: string, exceptSessionId?: string) {
  await db
    .delete(session)
    .where(exceptSessionId ? and(eq(session.userId, userId), ne(session.id, exceptSessionId)) : eq(session.userId, userId));
}
