import { describe, expect, it } from 'vitest';
import { nodeFile, relativeDocLink, relinkDoc, resolveDocLink } from './links.js';

describe('nodeFile()', () => {
  it('maps folders to index.md and docs to <slug>.md', () => {
    expect(nodeFile({ kind: 'folder', path: 'payments' })).toBe('payments/index.md');
    expect(nodeFile({ kind: 'doc', path: 'payments/card' })).toBe('payments/card.md');
  });
});

describe('relativeDocLink()', () => {
  it.each([
    ['card.md', 'refund.md', './refund.md'],
    ['payments/card.md', 'payments/refund.md', './refund.md'],
    ['payments/card.md', 'auth/login.md', '../auth/login.md'],
    ['payments/card.md', 'overview.md', '../overview.md'],
    ['overview.md', 'payments/card/limits.md', './payments/card/limits.md'],
    ['payments/index.md', 'payments/card/index.md', './card/index.md'],
    ['a/b/c.md', 'a/x.md', '../x.md'],
    ['payments/card.md', 'payments/card.md', './card.md'],
  ])('%s → %s', (from, to, expected) => {
    expect(relativeDocLink(from, to)).toBe(expected);
  });

  it('round-trips through resolveDocLink', () => {
    const files = ['overview.md', 'payments/index.md', 'payments/card.md', 'auth/sso/saml.md'];
    for (const from of files) {
      for (const to of files) expect(resolveDocLink(from, relativeDocLink(from, to))?.file).toBe(to);
    }
  });
});

describe('resolveDocLink()', () => {
  it('resolves relative paths and keeps the anchor', () => {
    expect(resolveDocLink('payments/card.md', '../auth/login.md#sso')).toEqual({ file: 'auth/login.md', hash: '#sso' });
    expect(resolveDocLink('payments/card.md', 'refund.md')).toEqual({ file: 'payments/refund.md', hash: '' });
    expect(resolveDocLink('overview.md', './a%20b.md')).toEqual({ file: 'a b.md', hash: '' });
  });

  it('ignores external links, anchors and non-markdown files', () => {
    for (const href of ['https://example.com/a.md', 'mailto:a@b.c', '#top', '/abs.md', 'image.png', 'javascript:x.md']) {
      expect(resolveDocLink('payments/card.md', href)).toBeNull();
    }
  });

  it('rejects paths above the repository root', () => {
    expect(resolveDocLink('card.md', '../secret.md')).toBeNull();
  });
});

describe('relinkDoc()', () => {
  // auth/login.md moved to accounts/login.md; overview.md and payments/card.md stayed.
  const files = new Map([
    ['overview.md', 'overview.md'],
    ['payments/card.md', 'payments/card.md'],
    ['auth/login.md', 'accounts/login.md'],
  ]);

  it('rewrites links to a moved document, keeping the anchor', () => {
    expect(relinkDoc('See [login](../auth/login.md#form).', 'payments/card.md', 'payments/card.md', files)).toBe(
      'See [login](../accounts/login.md#form).',
    );
  });

  it('rewrites the moved document\'s own links', () => {
    expect(relinkDoc('[Card](../payments/card.md)', 'auth/login.md', 'accounts/deep/login.md', files)).toBe(
      '[Card](../../payments/card.md)',
    );
  });

  it('handles titles, angle brackets, images and reference definitions', () => {
    const body = ['[a](./auth/login.md "Login")', '[b](<./auth/login.md>)', '![c](./auth/login.md)', '[d]: ./auth/login.md'].join('\n');
    expect(relinkDoc(body, 'overview.md', 'overview.md', files)).toBe(
      ['[a](./accounts/login.md "Login")', '[b](<./accounts/login.md>)', '![c](./accounts/login.md)', '[d]: ./accounts/login.md'].join('\n'),
    );
  });

  it('leaves external, unknown and unchanged links, and code alone', () => {
    const body = [
      '[x](https://example.com/auth/login.md) [y](./missing.md) [z](./payments/card.md) [t](#top)',
      '`[c](./auth/login.md)`',
      '```',
      '[f](./auth/login.md)',
      '```',
    ].join('\n');
    expect(relinkDoc(body, 'overview.md', 'overview.md', files)).toBe(body);
  });
});
