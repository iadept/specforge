import { describe, expect, it } from 'vitest';
import { managedFile, parseFile, renderFile } from './files.js';

describe('sync files', () => {
  it('maps repository files to nodes', () => {
    expect(managedFile('pay/index.md')).toEqual({ kind: 'folder', path: 'pay' });
    expect(managedFile('pay/card.md')).toEqual({ kind: 'doc', path: 'pay/card' });
    expect(managedFile('index.md')).toBeNull();
    expect(managedFile('README.md')).toBeNull();
    expect(managedFile('pay/_assets/logo.png')).toBeNull();
    expect(managedFile('Pay/card.md')).toBeNull();
  });

  it('stores only the document text', () => {
    expect(renderFile('# Card\n\nText\n\n')).toBe('# Card\n\nText\n');
    expect(renderFile('')).toBe('');
    expect(parseFile('# SBP\r\n\r\nQR\r\n')).toBe('# SBP\n\nQR');
  });
});
