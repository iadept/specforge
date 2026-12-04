import type { MeDto, UserDto } from '@specforge/shared';
import type { user } from './db/schema.js';

export function toUserDto(u: typeof user.$inferSelect): UserDto {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    isAdmin: u.isAdmin,
    status: u.status,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt.toISOString(),
  };
}

export function toMeDto(u: typeof user.$inferSelect, impersonator: typeof user.$inferSelect | null = null): MeDto {
  return {
    user: toUserDto(u),
    impersonator: impersonator && { id: impersonator.id, name: impersonator.name, email: impersonator.email },
  };
}
