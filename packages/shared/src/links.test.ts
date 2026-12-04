import { describe, expect, it } from 'vitest';
import { nodeFile, relativeDocLink, resolveDocLink } from './links.js';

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
