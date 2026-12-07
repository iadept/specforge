import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { user } from '../db/schema.js';
import { HttpError } from '../errors.js';
import { verifyPassword } from './password.js';

// Checks an email + password pair: shared by UI login and the MCP server.
export async function checkCredentials(db: Db, email: string, password: string) {
  const [found] = await db
    .select()
    .from(user)
    .where(eq(sql`lower(${user.email})`, email.toLowerCase()))
    .limit(1);
  if (!found || !(await verifyPassword(found.passwordHash, password))) {
    throw new HttpError(401, 'invalid_credentials', 'Invalid email or password');
  }
  if (found.status !== 'active') {
    throw new HttpError(403, 'user_blocked', 'Account is blocked');
  }
  return found;
}
