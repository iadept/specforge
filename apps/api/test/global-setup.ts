import { loadEnvFile } from '../src/config.js';
import { resetDatabase } from '../src/db/index.js';

// Пересоздаёт схему тестовой БД и применяет миграции один раз на прогон.
export default async function setup() {
  loadEnvFile();
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  await resetDatabase(url);
}
