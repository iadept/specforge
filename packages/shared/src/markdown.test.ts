import { describe, expect, it } from 'vitest';
import { dropEmptyLineBreaks, trimBody } from './markdown.js';

describe('dropEmptyLineBreaks()', () => {
  it('removes empty-paragraph placeholders between blocks', () => {
    expect(dropEmptyLineBreaks('one\n\n<br />\n\n<br />\n\ntwo\n')).toBe('one\n\ntwo\n');
    expect(dropEmptyLineBreaks('<br />\n\n# Title\n')).toBe('# Title\n');
    expect(dropEmptyLineBreaks('text\n\n<br>\n')).toBe('text\n');
  });

  it('keeps inline breaks and code blocks', () => {
    expect(dropEmptyLineBreaks('a<br />b\n')).toBe('a<br />b\n');
    const code = '```html\n<br />\n\n\n<br />\n```\n';
    expect(dropEmptyLineBreaks(code)).toBe(code);
  });

  it('leaves ordinary blank lines alone', () => {
    expect(dropEmptyLineBreaks('a\n\nb\n')).toBe('a\n\nb\n');
  });
});

describe('trimBody()', () => {
  it('removes whitespace at the start and end of the text', () => {
    expect(trimBody('\n\n  # Title\n\ntext  \n\n')).toBe('# Title\n\ntext');
    expect(trimBody('\t  text')).toBe('text');
  });

  it('keeps whitespace inside the text', () => {
    expect(trimBody('a\n\n  - b\n')).toBe('a\n\n  - b');
  });

  it('turns whitespace-only text into an empty one', () => {
    expect(trimBody(' \n\t\n')).toBe('');
    expect(trimBody('')).toBe('');
  });
});
