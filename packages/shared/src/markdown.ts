const BR_LINE = /^\s*<br\s*\/?\s*>\s*$/i;
const FENCE = /^\s*(`{3,}|~{3,})/;

// Визуальный редактор сохраняет пустой абзац строкой «<br />». В Markdown пустых абзацев нет,
// а в просмотре и в git такая строка видна как текст, поэтому её убираем вместе с лишней пустой строкой.
// Внутри блоков кода текст не трогаем.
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
