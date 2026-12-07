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
