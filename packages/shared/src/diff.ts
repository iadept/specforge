// Построчный дифф (алгоритм Майерса) для просмотра правок фичи (Figma: DiffLine).

export type DiffOp = 'context' | 'add' | 'remove';
export type DiffLine = { op: DiffOp; text: string; oldNo: number | null; newNo: number | null };
// Кусок диффа с контекстом вокруг правок; между кусками — пропущенные неизменные строки.
export type DiffHunk = { lines: DiffLine[]; skippedBefore: number };

export const splitLines = (text: string) => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Array<number>(2 * max + 3).fill(0);
  const trace: number[][] = [];
  const goesDown = (vv: number[], k: number, d: number) => k === -d || (k !== d && vv[offset + k - 1]! < vv[offset + k + 1]!);

  search: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = goesDown(v, k, d) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) break search;
    }
  }

  // Обратный проход по сохранённым шагам даёт путь правок с конца.
  const ops: { op: DiffOp; text: string }[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d]!;
    const k = x - y;
    const prevK = goesDown(vv, k, d) ? k + 1 : k - 1;
    const prevX = vv[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ op: 'context', text: a[x - 1]! });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ op: 'add', text: b[y - 1]! });
      else ops.push({ op: 'remove', text: a[x - 1]! });
    }
    x = prevX;
    y = prevY;
  }
  ops.reverse();

  let oldNo = 0;
  let newNo = 0;
  return ops.map(({ op, text }) => ({
    op,
    text,
    oldNo: op === 'add' ? null : ++oldNo,
    newNo: op === 'remove' ? null : ++newNo,
  }));
}

export const diffStats = (lines: DiffLine[]) => ({
  added: lines.filter((l) => l.op === 'add').length,
  removed: lines.filter((l) => l.op === 'remove').length,
});

// Правки с context строками вокруг; длинные неизменные участки сворачиваются.
export function diffHunks(lines: DiffLine[], context = 3): DiffHunk[] {
  const keep = lines.map(() => false);
  lines.forEach((l, i) => {
    if (l.op === 'context') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep[j] = true;
  });
  const hunks: DiffHunk[] = [];
  let skipped = 0;
  let current: DiffHunk | null = null;
  lines.forEach((l, i) => {
    if (!keep[i]) {
      skipped++;
      current = null;
      return;
    }
    if (!current) {
      current = { lines: [], skippedBefore: skipped };
      hunks.push(current);
      skipped = 0;
    }
    current.lines.push(l);
  });
  return hunks;
}

// Замена участка base[start, end) строками lines.
type Edit = { start: number; end: number; lines: string[] };

function editsOf(base: string, other: string): Edit[] {
  const edits: Edit[] = [];
  let at = 0;
  let current: Edit | null = null;
  for (const l of diffLines(base, other)) {
    if (l.op === 'context') {
      current = null;
      at++;
      continue;
    }
    if (!current) {
      current = { start: at, end: at, lines: [] };
      edits.push(current);
    }
    if (l.op === 'remove') {
      at++;
      current.end = at;
    } else current.lines.push(l.text);
  }
  return edits;
}

const applyEdits = (base: string[], start: number, end: number, edits: Edit[]) => {
  const out: string[] = [];
  let at = start;
  for (const e of edits) {
    out.push(...base.slice(at, e.start), ...e.lines);
    at = e.end;
  }
  return [...out, ...base.slice(at, end)];
};

// Трёхстороннее слияние по строкам (как diff3): правки обеих сторон относительно base.
// Пересекающиеся или соседние правки, давшие разный текст, — конфликт: такие места решает человек.
export function merge3(base: string, ours: string, theirs: string): { ok: true; text: string } | { ok: false; conflicts: number } {
  if (ours === theirs) return { ok: true, text: ours };
  if (base === ours) return { ok: true, text: theirs };
  if (base === theirs) return { ok: true, text: ours };

  const baseLines = splitLines(base);
  const all = [...editsOf(base, ours).map((e) => ({ ...e, side: 0 })), ...editsOf(base, theirs).map((e) => ({ ...e, side: 1 }))].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
  const out: string[] = [];
  let at = 0;
  let conflicts = 0;
  for (let i = 0; i < all.length; ) {
    // Группа правок, задевающих один участок base.
    const group = [all[i]!];
    let end = all[i]!.end;
    for (i++; i < all.length && all[i]!.start <= end; i++) {
      group.push(all[i]!);
      end = Math.max(end, all[i]!.end);
    }
    const start = group[0]!.start;
    const sides = [0, 1].map((side) => group.filter((e) => e.side === side));
    let lines: string[];
    if (!sides[0]!.length || !sides[1]!.length) lines = applyEdits(baseLines, start, end, group);
    else {
      const a = applyEdits(baseLines, start, end, sides[0]!);
      const b = applyEdits(baseLines, start, end, sides[1]!);
      if (a.join('\n') !== b.join('\n')) conflicts++;
      lines = a;
    }
    out.push(...baseLines.slice(at, start), ...lines);
    at = end;
  }
  out.push(...baseLines.slice(at));
  if (conflicts) return { ok: false, conflicts };
  const text = out.join('\n');
  return { ok: true, text: ours.endsWith('\n') || theirs.endsWith('\n') ? `${text}\n` : text };
}
