import { createInterface } from 'node:readline/promises';
import { loadEnvFile } from './config.js';
import { resetDatabase } from './db/index.js';

// Полная очистка БД для разработки: `pnpm db:reset` (спросит подтверждение) или `pnpm db:reset --yes`.
// После неё UI снова предложит создать первого администратора.
loadEnvFile();
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to reset the database with NODE_ENV=production');
  process.exit(1);
}

// Пароль в выводе не показываем.
const target = new URL(url);
target.password = '';
const where = `${target.host}${target.pathname}`;

if (!process.argv.includes('--yes')) {
  if (!process.stdin.isTTY) {
    console.error(`Pass --yes to delete all data in ${where} without a prompt`);
    process.exit(1);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Delete ALL data in ${where}? Type "reset" to confirm: `);
  rl.close();
  if (answer.trim() !== 'reset') {
    console.log('Cancelled');
    process.exit(1);
  }
}

await resetDatabase(url);
console.log(`Database ${where} is empty; migrations applied`);
