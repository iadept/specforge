import { z } from 'zod';

export const NODE_KINDS = ['folder', 'doc'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l',
  м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

// Slug for a git path: Cyrillic is transliterated, everything else becomes hyphens.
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

// A node has no separate title: its name is the file name (slug). Set either as a ready slug,
// or as any text in name, from which the slug is derived (with a suffix on collision).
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
  // Version the edit started from; if the document was changed meanwhile, 409.
  baseVersionId: z.string().uuid(),
  slug: slug.optional(),
  // Move to another folder; null means the root.
  parentId: z.string().uuid().nullable().optional(),
  body: z.string().optional(),
});
export type UpdateNodeBody = z.infer<typeof updateNodeBody>;

export type TreeNodeDto = {
  id: string;
  parentId: string | null;
  kind: NodeKind;
  // File name without extension; also the node name in the UI.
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
