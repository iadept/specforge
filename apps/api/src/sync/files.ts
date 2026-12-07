import { SLUG_PATTERN } from '@specforge/shared';

// How a node is stored in the repo:
// folder: <path>/index.md, document: <path>.md.

export type FileNode = { kind: 'folder' | 'doc'; path: string };

// Files managed by Specforge: every path segment is a slug. Everything else (README.md, AGENTS.md,
// images, root index.md) is not imported and is left untouched on export.
export function managedFile(file: string): FileNode | null {
  const parts = file.split('/');
  const name = parts.pop()!;
  if (!name.endsWith('.md') || !parts.every((p) => SLUG_PATTERN.test(p))) return null;
  if (name === 'index.md') return parts.length ? { kind: 'folder', path: parts.join('/') } : null;
  const slug = name.slice(0, -3);
  return SLUG_PATTERN.test(slug) ? { kind: 'doc', path: [...parts, slug].join('/') } : null;
}

// A file is just the document text, no front-matter. The document is identified by the file path;
// title and order are stored only in the DB.
export const renderFile = (body: string) => {
  const text = body.replace(/\n+$/, '');
  return text ? `${text}\n` : '';
};

export const parseFile = (raw: string) => raw.replace(/\r\n/g, '\n').replace(/\n+$/, '');
