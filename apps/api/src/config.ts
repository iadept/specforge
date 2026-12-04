import { resolve } from 'node:path';
import { z } from 'zod';
import { findUp } from './paths.js';

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  SESSION_TTL_DAYS: z.coerce.number().positive().default(14),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  LOGIN_RATE_LIMIT: z.coerce.number().int().positive().default(10),
  PORT: z.coerce.number().int().positive().default(3000),
  // Внешний адрес сервера (https://docs.example.com): по нему MCP-клиенты находят вход через браузер. Без него берётся из запроса.
  PUBLIC_URL: z
    .string()
    .optional()
    .refine((v) => !v || URL.canParse(v), 'PUBLIC_URL must be a URL'),
  // Каталог на сервере, внутри которого могут лежать git-папки проектов. Без него такие проекты выключены.
  GIT_LOCAL_ROOT: z.string().optional(),
  // 32 байта в base64: ключ шифрования секретов в БД (токены GitLab и GitHub проектов). Без него интеграция выключена.
  SECRETS_KEY: z
    .string()
    .optional()
    .refine((v) => v === undefined || v === '' || Buffer.from(v, 'base64').length === 32, 'SECRETS_KEY must be 32 bytes in base64'),
});

export type Config = {
  databaseUrl: string;
  sessionTtlDays: number;
  cookieSecure: boolean;
  loginRateLimit: number;
  port: number;
  publicUrl?: string;
  gitLocalRoot?: string;
  secretsKey?: Buffer;
};

export function loadEnvFile() {
  const path = findUp('.env');
  if (path) process.loadEnvFile(path);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = envSchema.parse(env);
  return {
    databaseUrl: e.DATABASE_URL,
    sessionTtlDays: e.SESSION_TTL_DAYS,
    cookieSecure: e.COOKIE_SECURE,
    loginRateLimit: e.LOGIN_RATE_LIMIT,
    port: e.PORT,
    publicUrl: e.PUBLIC_URL ? e.PUBLIC_URL.replace(/\/+$/, '') : undefined,
    gitLocalRoot: e.GIT_LOCAL_ROOT ? resolve(e.GIT_LOCAL_ROOT) : undefined,
    secretsKey: e.SECRETS_KEY ? Buffer.from(e.SECRETS_KEY, 'base64') : undefined,
  };
}
