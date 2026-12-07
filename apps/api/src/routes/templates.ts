import { type TemplateDto, type TemplateListItemDto, templateBody, updateTemplateBody } from '@specforge/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireSpace, requireUser } from '../auth/guards.js';
import { space, template } from '../db/schema.js';
import { notFound } from '../errors.js';

const spaceParams = z.object({ id: z.string().uuid() });
const templateParams = spaceParams.extend({ templateId: z.string().uuid() });

type TemplateRow = typeof template.$inferSelect;

const toDto = (t: TemplateRow): TemplateDto => ({
  id: t.id,
  name: t.name,
  body: t.body,
  createdAt: t.createdAt.toISOString(),
  updatedAt: t.updatedAt.toISOString(),
});

// Project templates. No roles: any user sees and edits them.
export const templateRoutes: FastifyPluginAsync = async (app) => {
  // All templates of all projects, for the templates page in the settings menu.
  app.get('/templates', async (request): Promise<TemplateListItemDto[]> => {
    requireUser(request);
    const rows = await app.db
      .select({ template, spaceName: space.name, spaceSlug: space.slug })
      .from(template)
      .innerJoin(space, eq(space.id, template.spaceId))
      .orderBy(asc(space.name), asc(template.name));
    return rows.map((r) => ({ ...toDto(r.template), spaceName: r.spaceName, spaceSlug: r.spaceSlug }));
  });

  app.get('/spaces/:id/templates', async (request) => {
    const { id } = spaceParams.parse(request.params);
    await requireSpace(request, id);
    const rows = await app.db.select().from(template).where(eq(template.spaceId, id)).orderBy(asc(template.name));
    return rows.map(toDto);
  });

  app.post('/spaces/:id/templates', async (request, reply) => {
    const { id } = spaceParams.parse(request.params);
    await requireSpace(request, id);
    const body = templateBody.parse(request.body);
    const [created] = await app.db.insert(template).values({ spaceId: id, ...body }).returning();
    return reply.status(201).send(toDto(created!));
  });

  app.patch('/spaces/:id/templates/:templateId', async (request) => {
    const { id, templateId } = templateParams.parse(request.params);
    await requireSpace(request, id);
    const body = updateTemplateBody.parse(request.body);
    const [updated] = await app.db
      .update(template)
      .set({ ...body, updatedAt: new Date() })
      .where(and(eq(template.id, templateId), eq(template.spaceId, id)))
      .returning();
    if (!updated) throw notFound('Template not found');
    return toDto(updated);
  });

  app.delete('/spaces/:id/templates/:templateId', async (request, reply) => {
    const { id, templateId } = templateParams.parse(request.params);
    await requireSpace(request, id);
    const [deleted] = await app.db
      .delete(template)
      .where(and(eq(template.id, templateId), eq(template.spaceId, id)))
      .returning({ id: template.id });
    if (!deleted) throw notFound('Template not found');
    return reply.status(204).send();
  });
};
