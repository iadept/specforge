import { SLUG_PATTERN } from '@specforge/shared';

// Как узел лежит в репозитории (ARCHITECTURE.md, «Как узел ложится в файл»):
// папка — <path>/index.md, документ — <path>.md.

export type FileNode = { kind: 'folder' | 'doc'; path: string };

// Файлы, которыми управляет Specforge: все сегменты пути — slug. Остальное (README.md, AGENTS.md,
// картинки, корневой index.md) не импортируется и при выгрузке не трогается.
export function managedFile(file: string): FileNode | null {
  const parts = file.split('/');
  const name = parts.pop()!;
  if (!name.endsWith('.md') || !parts.every((p) => SLUG_PATTERN.test(p))) return null;
  if (name === 'index.md') return parts.length ? { kind: 'folder', path: parts.join('/') } : null;
  const slug = name.slice(0, -3);
  return SLUG_PATTERN.test(slug) ? { kind: 'doc', path: [...parts, slug].join('/') } : null;
}

// Файл — это только текст документа: без front-matter. Документ узнаётся по пути файла,
// заголовок и порядок хранятся только в БД.
export const renderFile = (body: string) => {
  const text = body.replace(/\n+$/, '');
  return text ? `${text}\n` : '';
};

export const parseFile = (raw: string) => raw.replace(/\r\n/g, '\n').replace(/\n+$/, '');
