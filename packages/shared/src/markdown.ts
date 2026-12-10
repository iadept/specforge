const BR_LINE = /^\s*<br\s*\/?\s*>\s*$/i;
const FENCE = /^\s*(`{3,}|~{3,})/;

// The visual editor saves an empty paragraph as the line "<br />". Markdown has no empty paragraphs,
// and in preview and git the line shows up as text, so we drop it along with the extra blank line.
// Text inside code blocks is left untouched.
export function dropEmptyLineBreaks(md: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  let afterBr = false;
  for (const line of md.split('\n')) {
    const marker = line.match(FENCE)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      out.push(line);
      continue;
    }
    if (BR_LINE.test(line)) {
      afterBr = true;
      continue;
    }
    const blank = line.trim() === '';
    if (blank && afterBr && (out.length === 0 || out[out.length - 1]!.trim() === '')) continue;
    if (!blank) afterBr = false;
    if (marker) fence = marker;
    out.push(line);
  }
  return out.join('\n');
}

// Document text is stored without leading and trailing whitespace: blank lines, spaces and indentation.
export function trimBody(md: string): string {
  return md.trim();
}
