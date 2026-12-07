import { z } from 'zod';

// Project template: Markdown the editor inserts at the cursor position.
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

// Template in the shared list (settings menu): with the project it belongs to.
export type TemplateListItemDto = TemplateDto & { spaceName: string; spaceSlug: string };
