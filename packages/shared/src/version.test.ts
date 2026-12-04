import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from './version.js';

const versionOf = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')).version;

// Версия задаётся в одном месте, но записана в нескольких файлах: они не должны разойтись.
describe('APP_VERSION', () => {
  it('matches every package.json', () => {
    for (const path of ['../../../package.json', '../../../apps/api/package.json', '../../../apps/web/package.json', '../package.json']) {
      expect(versionOf(path), path).toBe(APP_VERSION);
    }
  });

  it('has a CHANGELOG entry', () => {
    const changelog = readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8');
    expect(changelog).toContain(`## [${APP_VERSION}]`);
  });
});
