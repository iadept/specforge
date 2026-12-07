import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { space } from '../db/schema.js';
import { forbidden, HttpError, notFound, unauthorized } from '../errors.js';

// Routes available until the user changes the issued password.
const PASSWORD_CHANGE_ALLOWED = new Set(['GET /api/me', 'POST /api/auth/change-password', 'POST /api/auth/logout']);

export function requireUser(request: FastifyRequest) {
  const auth = request.auth;
  if (!auth) throw unauthorized();
  const route = `${request.method} ${request.routeOptions.url}`;
  // An admin acting as the user doesn't change their password and bypasses this restriction.
  if (auth.user.mustChangePassword && !auth.impersonator && !PASSWORD_CHANGE_ALLOWED.has(route)) {
    throw new HttpError(403, 'password_change_required', 'Change your password first');
  }
  return auth;
}

export function requireAdmin(request: FastifyRequest) {
  const auth = requireUser(request);
  if (!auth.user.isAdmin) throw forbidden();
  return auth;
}

// No project roles: any logged-in user reads and edits any project. Returns the project itself.
export async function requireSpace(request: FastifyRequest, spaceId: string) {
  requireUser(request);
  const [found] = await request.server.db.select().from(space).where(eq(space.id, spaceId)).limit(1);
  if (!found) throw notFound('Project not found');
  return found;
}
