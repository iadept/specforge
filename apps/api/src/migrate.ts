import { loadEnvFile, readConfig } from './config.js';
import { createDb, runMigrations } from './db/index.js';

loadEnvFile();
const config = readConfig();
const { db, close } = createDb(config.databaseUrl);
try {
  await runMigrations(db);
  console.log('Migrations applied');
} finally {
  await close();
}
