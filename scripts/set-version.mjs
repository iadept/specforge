// Sets the Specforge version everywhere it is recorded: pnpm version:set 0.2.0
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error('Usage: pnpm version:set <major.minor.patch>');
  process.exit(1);
}

const root = fileURLToPath(new URL('..', import.meta.url));
for (const file of ['package.json', 'apps/api/package.json', 'apps/web/package.json', 'packages/shared/package.json']) {
  const path = root + file;
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  pkg.version = version;
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}

const versionFile = `${root}packages/shared/src/version.ts`;
writeFileSync(versionFile, readFileSync(versionFile, 'utf8').replace(/APP_VERSION = '[^']*'/, `APP_VERSION = '${version}'`));

// Unreleased changes become the new version's section.
const changelogFile = `${root}CHANGELOG.md`;
const changelog = readFileSync(changelogFile, 'utf8');
if (!changelog.includes(`## [${version}]`)) {
  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(changelogFile, changelog.replace('## [Unreleased]\n', `## [Unreleased]\n\n## [${version}] - ${date}\n`));
}

console.log(`Version set to ${version}. Review CHANGELOG.md, commit, then tag: git tag v${version}`);
