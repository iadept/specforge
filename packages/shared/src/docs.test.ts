import { describe, expect, it } from 'vitest';
import { SLUG_PATTERN, slugify } from './docs.js';

describe('slugify', () => {
  it('transliterates Cyrillic and Latin letters with diacritics', () => {
    expect(slugify('Оплата по СБП')).toBe('oplata-po-sbp');
    expect(slugify('Щука, ёлка и объём')).toBe('schuka-yolka-i-obyom');
    expect(slugify('Київ і Їжак, ґанок')).toBe('kiyiv-i-yizhak-ganok');
    expect(slugify('Grüße aus München')).toBe('gruesse-aus-muenchen');
    expect(slugify('Zażółć gęślą jaźń')).toBe('zazolc-gesla-jazn');
  });

  it('keeps camelCase words together and trims separators', () => {
    expect(slugify('fooBar API v2')).toBe('foobar-api-v2');
    expect(slugify('  --Refunds API--  ')).toBe('refunds-api');
  });

  it('cuts to 80 characters without a trailing hyphen', () => {
    const slug = slugify(`${'a'.repeat(79)} b`);
    expect(slug).toBe('a'.repeat(79));
  });

  it('falls back to "doc" and always matches the slug pattern', () => {
    expect(slugify('!!!')).toBe('doc');
    for (const name of ['你好', '🚀 Launch', 'C++ & C#', '100%', 'Ελληνικά']) {
      expect(slugify(name), name).toMatch(SLUG_PATTERN);
    }
  });
});
