import { describe, expect, it } from 'vitest';
import { diffHunks, diffLines, diffStats, merge3 } from './diff.js';

const ops = (oldText: string, newText: string) => diffLines(oldText, newText).map((l) => `${{ context: ' ', add: '+', remove: '-' }[l.op]}${l.text}`);

describe('diffLines', () => {
  it('marks changed lines and keeps the rest', () => {
    expect(ops('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual([' a', '-b', '+B', ' c', '+d']);
  });

  it('handles empty sides', () => {
    expect(ops('', 'x\ny')).toEqual(['+x', '+y']);
    expect(ops('x\n', '')).toEqual(['-x']);
    expect(ops('', '')).toEqual([]);
  });

  it('numbers lines on both sides', () => {
    const lines = diffLines('a\nb\nc', 'a\nc\nd');
    expect(lines.map((l) => [l.oldNo, l.newNo])).toEqual([
      [1, 1],
      [2, null],
      [3, 2],
      [null, 3],
    ]);
    expect(diffStats(lines)).toEqual({ added: 1, removed: 1 });
  });
});

describe('diffHunks', () => {
  it('keeps context around changes and folds the rest', () => {
    const old = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join('\n');
    const changed = old.replace('l10', 'L10');
    const [hunk, ...rest] = diffHunks(diffLines(old, changed), 2);
    expect(rest).toEqual([]);
    expect(hunk!.skippedBefore).toBe(7);
    expect(hunk!.lines.map((l) => l.text)).toEqual(['l8', 'l9', 'l10', 'L10', 'l11', 'l12']);
  });
});

describe('merge3', () => {
  const base = 'a\nb\nc\nd\ne';
  it('combines edits in different places', () => {
    expect(merge3(base, 'A\nb\nc\nd\ne', 'a\nb\nc\nd\nE\nf')).toEqual({ ok: true, text: 'A\nb\nc\nd\nE\nf' });
  });

  it('takes the only changed side and identical edits once', () => {
    expect(merge3(base, base, 'x')).toEqual({ ok: true, text: 'x' });
    expect(merge3(base, 'a\nB\nc\nd\ne', 'a\nB\nc\nd\ne')).toEqual({ ok: true, text: 'a\nB\nc\nd\ne' });
  });

  it('reports overlapping different edits as conflicts', () => {
    expect(merge3(base, 'a\nB1\nc\nd\ne', 'a\nB2\nc\nd\ne')).toEqual({ ok: false, conflicts: 1 });
    expect(merge3('', 'one', 'two')).toEqual({ ok: false, conflicts: 1 });
  });
});
