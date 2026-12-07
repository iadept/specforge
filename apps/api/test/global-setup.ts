import { loadEnvFile } from '../src/config.js';
import { resetDatabase } from '../src/db/index.js';

// Recreates the test DB schema and applies migrations once per run.
export default async function setup() {
  loadEnvFile();
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  await resetDatabase(url);
}
