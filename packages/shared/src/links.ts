import type { NodeKind } from './docs.js';

// Node file in the repository: a folder is a directory with index.md, a document is <slug>.md.
export const nodeFile = (node: { kind: NodeKind | string; path: string }) =>
  node.kind === 'folder' ? `${node.path}/index.md` : `${node.path}.md`;

const dirOf = (file: string) => file.split('/').slice(0, -1);

// A link between documents is a relative file path, as GitLab and agents in git understand it.
export function relativeDocLink(fromFile: string, toFile: string): string {
  const from = dirOf(fromFile);
  const to = toFile.split('/');
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  const up = from.slice(common).map(() => '..');
  const rest = to.slice(common);
  return up.length ? [...up, ...rest].join('/') : `./${rest.join('/')}`;
}

// Parses a link from a document. External URLs, anchors and non-.md links give null.
// A path escaping the repository root is also null: no such document can exist in the project.
export function resolveDocLink(fromFile: string, href: string): { file: string; hash: string } | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('/') || href.startsWith('#')) return null;
  const hashAt = href.indexOf('#');
  const hash = hashAt >= 0 ? href.slice(hashAt) : '';
  const pathPart = (hashAt >= 0 ? href.slice(0, hashAt) : href).split('?')[0]!;
  if (!pathPart.endsWith('.md')) return null;

  let decoded: string;
  try {
    decoded = decodeURI(pathPart);
  } catch {
    return null;
  }
  const parts = dirOf(fromFile);
  for (const segment of decoded.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return { file: parts.join('/'), hash };
}

// Inline links and images: [text](href "title"), href optionally in <>.
const INLINE_LINK = /(\]\(\s*)(<[^>\n]*>|[^\s)]+)/g;
// Reference definitions: [label]: href.
const REFERENCE_DEF = /^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]*>|\S+)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// Inline code spans: links inside them are text.
const CODE_SPAN = /(`+)[\s\S]*?\1/g;

// Rewrites document links after a move. The document itself was fromFile and is now toFile;
// files maps every file of the tree before the move to its file after it. Links to files not in the tree,
// external links and links in code are left as they are.
export function relinkDoc(body: string, fromFile: string, toFile: string, files: ReadonlyMap<string, string>): string {
  const relink = (href: string) => {
    const bare = href.startsWith('<') ? href.slice(1, -1) : href;
    const target = resolveDocLink(fromFile, bare);
    const next = target && files.get(target.file);
    if (!next || (next === target.file && fromFile === toFile)) return href;
    const link = `${relativeDocLink(toFile, next)}${target.hash}`;
    return href.startsWith('<') ? `<${link}>` : link;
  };
  const relinkText = (text: string) => {
    let out = '';
    let last = 0;
    for (const code of text.matchAll(CODE_SPAN)) {
      out += text.slice(last, code.index).replace(INLINE_LINK, (_, open: string, href: string) => open + relink(href));
      out += code[0];
      last = code.index + code[0].length;
    }
    return out + text.slice(last).replace(INLINE_LINK, (_, open: string, href: string) => open + relink(href));
  };

  let fence: string | null = null;
  return body
    .split('\n')
    .map((line) => {
      const marker = FENCE.exec(line)?.[1];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      const def = REFERENCE_DEF.exec(line);
      if (def) return def[1] + relink(def[2]!) + line.slice(def[0].length);
      return relinkText(line);
    })
    .join('\n');
}
