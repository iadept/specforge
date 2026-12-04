import { z } from 'zod';

export const NODE_KINDS = ['folder', 'doc'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l',
  м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

// Slug для пути в git: транслитерация кириллицы, всё прочее — через дефис.
export function slugify(name: string): string {
  const slug = [...name.toLowerCase()]
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return slug || 'doc';
}

const slug = z.string().trim().regex(SLUG_PATTERN, 'Lowercase Latin letters, digits and hyphens only').max(80);

// Отдельного заголовка у узла нет: его имя — имя файла (slug). Задаётся либо готовым slug,
// либо любым текстом в name, из которого slug выводится (с суффиксом при совпадении).
export const createNodeBody = z
  .object({
    parentId: z.string().uuid().nullable(),
    kind: z.enum(NODE_KINDS),
    name: z.string().trim().min(1).max(300).optional(),
    slug: slug.optional(),
    body: z.string().default(''),
  })
  .refine((b) => b.name || b.slug, { message: 'Give the document a name', path: ['name'] });
export type CreateNodeBody = z.input<typeof createNodeBody>;

export const updateNodeBody = z.object({
  // Версия, с которой начиналась правка; если документ успели изменить — 409.
  baseVersionId: z.string().uuid(),
  slug: slug.optional(),
  // Перенос в другую папку; null — в корень.
  parentId: z.string().uuid().nullable().optional(),
  body: z.string().optional(),
});
export type UpdateNodeBody = z.infer<typeof updateNodeBody>;

export type TreeNodeDto = {
  id: string;
  parentId: string | null;
  kind: NodeKind;
  // Имя файла без расширения — оно же имя узла в интерфейсе.
  slug: string;
  sortKey: string;
  path: string;
  versionId: string;
};

export type DocDto = TreeNodeDto & {
  body: string;
  updatedAt: string;
  authorName: string | null;
};

export type VersionDto = {
  id: string;
  slug: string;
  authorName: string | null;
  createdAt: string;
};

export type VersionDetailDto = VersionDto & { body: string };
