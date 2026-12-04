import { buildApp } from './app.js';
import { loadEnvFile, readConfig } from './config.js';
import { createDb, runMigrations } from './db/index.js';

loadEnvFile();
const config = readConfig();
const { db } = createDb(config.databaseUrl);

await runMigrations(db);

const app = await buildApp({ db, config, logger: true });
await app.listen({ port: config.port, host: '0.0.0.0' });
