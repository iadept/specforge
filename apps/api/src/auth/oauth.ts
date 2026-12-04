import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { oauthToken, user } from '../db/schema.js';

export const ACCESS_TTL_SEC = 60 * 60;
export const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
export const CODE_TTL_SEC = 10 * 60;

export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');
export const newSecret = () => randomBytes(32).toString('base64url');

// PKCE S256: base64url(sha256(verifier)) должен совпасть с challenge из запроса авторизации.
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

// Выдаёт пару access + refresh; в БД лежат только хеши.
export async function issueTokens(db: Db, clientId: string, userId: string) {
  const access = newSecret();
  const refresh = newSecret();
  const at = (sec: number) => new Date(Date.now() + sec * 1000);
  await db.insert(oauthToken).values([
    { tokenHash: hashSecret(access), kind: 'access', clientId, userId, expiresAt: at(ACCESS_TTL_SEC) },
    { tokenHash: hashSecret(refresh), kind: 'refresh', clientId, userId, expiresAt: at(REFRESH_TTL_SEC) },
  ]);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_SEC, refresh_token: refresh };
}

// Пользователь по access-токену; заблокированные пользователи доступ теряют сразу.
export async function findTokenUser(db: Db, token: string) {
  const [row] = await db
    .select({ user })
    .from(oauthToken)
    .innerJoin(user, eq(user.id, oauthToken.userId))
    .where(and(eq(oauthToken.tokenHash, hashSecret(token)), eq(oauthToken.kind, 'access'), gt(oauthToken.expiresAt, new Date())))
    .limit(1);
  return row && row.user.status === 'active' ? row.user : null;
}
