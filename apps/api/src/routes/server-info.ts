import { APP_VERSION, type HealthDto, type ServerInfoDto } from '@specforge/shared';
import type { FastifyPluginAsync } from 'fastify';
import { requireUser } from '../auth/guards.js';

export const serverInfoRoutes: FastifyPluginAsync = async (app) => {
  // No auth: only the version, nothing about server settings.
  app.get('/health', async (): Promise<HealthDto> => ({ status: 'ok', version: APP_VERSION }));

  app.get('/server-info', async (request): Promise<ServerInfoDto> => {
    requireUser(request);
    return { version: APP_VERSION, localGit: Boolean(app.config.gitLocalRoot), secrets: Boolean(app.config.secretsKey) };
  });
};
