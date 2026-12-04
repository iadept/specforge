import { z } from 'zod';

// Шаблон проекта: Markdown, который редактор вставляет в позицию курсора.
export const templateBody = z.object({
  name: z.string().trim().min(1).max(200),
  body: z.string().max(100_000),
});
export type TemplateBody = z.infer<typeof templateBody>;

export const updateTemplateBody = templateBody.partial();
export type UpdateTemplateBody = z.infer<typeof updateTemplateBody>;

export type TemplateDto = {
  id: string;
  name: string;
  body: string;
  createdAt: string;
  updatedAt: string;
};

// Шаблон в общем списке (меню настроек): с проектом, к которому он привязан.
export type TemplateListItemDto = TemplateDto & { spaceName: string; spaceSlug: string };
