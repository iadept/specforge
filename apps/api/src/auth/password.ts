import { hash, verify } from '@node-rs/argon2';

// Algorithm.Argon2id; the const enum from @node-rs/argon2 is unavailable under verbatimModuleSyntax.
const ARGON2ID = 2;

export function hashPassword(password: string) {
  return hash(password, { algorithm: ARGON2ID });
}

export async function verifyPassword(passwordHash: string, password: string) {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}
