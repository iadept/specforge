import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { APP_VERSION, CHANGESET_STATUSES, CLOSED_CHANGESET_STATUSES, nodeFile } from '@specforge/shared';
import { and, asc, desc, eq, notInArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { checkCredentials } from '../auth/credentials.js';
import { findTokenUser } from '../auth/oauth.js';
import type { Db } from '../db/index.js';
import { changeset, space, user } from '../db/schema.js';
import { readDoc } from '../docs/common.js';
import { featureDiff } from '../docs/diff.js';
import { type ChangesetRow, featureScope, loadChangeset, logEvent } from '../docs/feature.js';
import { mainScope } from '../docs/main.js';
import { MergeConflicts, mergeChangeset } from '../docs/merge.js';
import { HttpError, unauthorized } from '../errors.js';
import { finishInGit } from './changesets.js';
import { baseUrl } from './oauth.js';

type McpUser = typeof user.$inferSelect;

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });

// New server per request: no sessions, state lives only in the DB.
// Actions (feature status change) are recorded as the logged-in user.
function buildMcpServer(app: FastifyInstance, actor: McpUser) {
  const { db } = app;
  const server = new McpServer({ name: 'specforge', version: APP_VERSION });

  server.registerTool(
    'list_projects',
    { description: 'List all projects (name and slug)' },
    async () => {
      const rows = await db.select({ name: space.name, slug: space.slug }).from(space).orderBy(asc(space.name));
      return json(rows);
    },
  );

  server.registerTool(
    'list_features',
    {
      description: 'List features (changesets) of a project',
      inputSchema: {
        slug: z.string().describe('Project slug'),
        status: z
          .enum(['active', 'all', ...CHANGESET_STATUSES])
          .default('active')
          .describe('active = not done (default), all, or one exact status'),
      },
    },
    async ({ slug, status }) => {
      const [found] = await db.select({ id: space.id }).from(space).where(eq(space.slug, slug)).limit(1);
      if (!found) return { ...json({ error: `Project not found: ${slug}` }), isError: true };
      const rows = await db
        .select({
          id: changeset.id,
          title: changeset.title,
          status: changeset.status,
          author: user.name,
          updatedAt: changeset.updatedAt,
        })
        .from(changeset)
        .leftJoin(user, eq(user.id, changeset.authorId))
        .where(
          and(
            eq(changeset.spaceId, found.id),
            status === 'all'
              ? undefined
              : status === 'active'
                ? notInArray(changeset.status, [...CLOSED_CHANGESET_STATUSES])
                : eq(changeset.status, status),
          ),
        )
        .orderBy(desc(changeset.updatedAt));
      return json(rows);
    },
  );

  // Project by slug; feature (id or name) means its draft, without it main.
  async function resolveScope(slug: string, feature?: string) {
    const [found] = await db.select({ id: space.id }).from(space).where(eq(space.slug, slug)).limit(1);
    if (!found) throw new Error(`Project not found: ${slug}`);
    if (!feature) return mainScope(db, found.id);
    return featureScope(db, await findFeature(found.id, feature));
  }

  async function findFeature(spaceId: string, ref: string) {
    const rows = await db.select().from(changeset).where(eq(changeset.spaceId, spaceId));
    const hits = rows.filter((c) => c.id === ref || c.title === ref);
    if (hits.length === 0) throw new Error(`Feature not found: ${ref}`);
    if (hits.length > 1) throw new Error(`Several features are named “${ref}”: use the id`);
    return hits[0]!;
  }

  // Return errors to the client as text instead of failing the request.
  const guarded =
    <A>(fn: (args: A) => Promise<unknown>) =>
    async (args: A) => {
      try {
        return json(await fn(args));
      } catch (err) {
        if (err instanceof HttpError || err instanceof Error) return { ...json({ error: err.message }), isError: true };
        throw err;
      }
    };

  server.registerTool(
    'list_files',
    {
      description: 'List files of a project: main by default, or a feature draft',
      inputSchema: {
        slug: z.string().describe('Project slug'),
        feature: z.string().optional().describe('Feature id or title; main if omitted'),
      },
    },
    guarded(async ({ slug, feature }) => {
      const tree = await (await resolveScope(slug, feature)).tree();
      return tree.map((n) => ({ path: nodeFile(n), kind: n.kind })).sort((a, b) => a.path.localeCompare(b.path));
    }),
  );

  server.registerTool(
    'search_files',
    {
      description:
        'Full-text search over file names and text: main by default, or a feature draft. Every word is a prefix, all words must match; best matches first, up to 30. Matches in "snippet" are wrapped in «».',
      inputSchema: {
        slug: z.string().describe('Project slug'),
        query: z.string().describe('Words to look for, e.g. "refund policy"'),
        feature: z.string().optional().describe('Feature id or title; main if omitted'),
      },
    },
    guarded(async ({ slug, query, feature }) => {
      const hits = await (await resolveScope(slug, feature)).search(query);
      return hits.map((h) => ({ path: nodeFile(h), kind: h.kind, snippet: h.snippet }));
    }),
  );

  server.registerTool(
    'view_file',
    {
      description: 'Read a file of a project: main by default, or a feature draft',
      inputSchema: {
        slug: z.string().describe('Project slug'),
        path: z.string().describe('File path as returned by list_files'),
        feature: z.string().optional().describe('Feature id or title; main if omitted'),
      },
    },
    guarded(async ({ slug, path, feature }) => {
      const scope = await resolveScope(slug, feature);
      const found = (await scope.tree()).find((n) => nodeFile(n) === path);
      if (!found) throw new Error(`File not found: ${path}`);
      const doc = await readDoc(db, scope, found.id);
      return { path, body: doc.body, updatedAt: doc.updatedAt, author: doc.authorName };
    }),
  );

  // Writes always go to a feature draft: main changes only by merge (change_feature -> done).
  async function createInFeature(
    { slug, feature, path, name }: { slug: string; feature: string; path?: string; name: string },
    kind: 'folder' | 'doc',
  ) {
    const scope = await resolveScope(slug, feature);
    const dir = path?.replace(/^\/+|\/+$/g, '') ?? '';
    let parentId: string | null = null;
    if (dir) {
      const parent = (await scope.tree()).find((n) => n.kind === 'folder' && n.path === dir);
      if (!parent) throw new Error(`Folder not found: ${dir}`);
      parentId = parent.id;
    }
    const id = await scope.create({ parentId, kind, name, body: '' }, actor.id);
    const created = await scope.node(id);
    return { result: 'created', path: nodeFile(created) };
  }

  const locationSchema = {
    slug: z.string().describe('Project slug'),
    feature: z.string().describe('Feature id or title'),
    path: z.string().optional().describe('Path of the parent folder, e.g. "project"; root if omitted'),
    name: z.string().describe('Name; the file name is derived from it'),
  };

  server.registerTool(
    'create_folder',
    { description: 'Create a folder in a feature draft', inputSchema: locationSchema },
    guarded((args) => createInFeature(args, 'folder')),
  );

  server.registerTool(
    'create_file',
    { description: 'Create an empty file in a feature draft (fill it with edit_file)', inputSchema: locationSchema },
    guarded((args) => createInFeature(args, 'doc')),
  );

  server.registerTool(
    'edit_file',
    {
      description: 'Replace the content of a file in a feature draft',
      inputSchema: {
        slug: z.string().describe('Project slug'),
        feature: z.string().describe('Feature id or title'),
        path: z.string().describe('File path as returned by list_files'),
        content: z.string().describe('New markdown content of the whole file'),
      },
    },
    guarded(async ({ slug, feature, path, content }) => {
      const scope = await resolveScope(slug, feature);
      const found = (await scope.tree()).find((n) => nodeFile(n) === path);
      if (!found) throw new Error(`File not found: ${path}`);
      await scope.update(found.id, { baseVersionId: found.versionId, body: content }, actor.id);
      return { result: 'updated', path };
    }),
  );

  // Feature with the diff of its edits against the base: response of view_feature and change_feature.
  const featureView = async (cs: ChangesetRow) => ({
    id: cs.id,
    title: cs.title,
    status: cs.status,
    description: cs.description,
    diff: await featureDiff(db, cs),
  });

  async function findProject(slug: string) {
    const [found] = await db.select().from(space).where(eq(space.slug, slug)).limit(1);
    if (!found) throw new Error(`Project not found: ${slug}`);
    return found;
  }

  server.registerTool(
    'view_feature',
    {
      description: 'Show a feature: status and the diff of its file changes against its base',
      inputSchema: {
        slug: z.string().describe('Project slug'),
        feature: z.string().describe('Feature id or title'),
      },
    },
    guarded(async ({ slug, feature }) => featureView(await findFeature((await findProject(slug)).id, feature))),
  );

  // Status changes as in the UI: Draft -> In progress, and Done is a merge into main
  // (if the project has a git repository, main is exported to the project branch).
  server.registerTool(
    'change_feature',
    {
      description:
        'Change the description and/or the status of a feature. status in_progress: start a draft. ' +
        'status done: merge the feature into main (if the project has a git repository, main is pushed to git)',
      inputSchema: {
        slug: z.string().describe('Project slug'),
        feature: z.string().describe('Feature id or title'),
        description: z.string().optional().describe('New description; unchanged if omitted'),
        status: z.enum(['in_progress', 'done']).optional().describe('New status; unchanged if omitted'),
      },
    },
    guarded(async ({ slug, feature, description, status }) => {
      const s = await findProject(slug);
      let cs = await findFeature(s.id, feature);
      if (cs.status === 'done' && (description !== undefined || (status && status !== cs.status))) {
        throw new Error('A done feature can’t be changed');
      }

      if (description !== undefined && description !== cs.description) {
        await db.transaction(async (tx) => {
          await tx.update(changeset).set({ description, updatedAt: new Date() }).where(eq(changeset.id, cs.id));
          await logEvent(tx, { changesetId: cs.id, kind: 'description_changed', actorId: actor.id });
        });
        cs = await loadChangeset(db, s.id, cs.id);
      }
      if (!status || cs.status === status) return featureView(cs);

      if (status === 'in_progress') {
        if (cs.status !== 'draft') throw new Error('Status can only change in order: Draft, In progress, Done');
        await db.transaction(async (tx) => {
          await tx.update(changeset).set({ status, updatedAt: new Date() }).where(eq(changeset.id, cs.id));
          await logEvent(tx, { changesetId: cs.id, kind: 'status_changed', actorId: actor.id, data: { from: cs.status, to: status } });
        });
        return featureView(await loadChangeset(db, s.id, cs.id));
      }

      try {
        await mergeChangeset(db, s.id, cs.id, actor.id);
      } catch (err) {
        if (!(err instanceof MergeConflicts)) throw err;
        throw new Error(`${err.message}: ${err.conflicts.map((c) => `${c.file} (${c.reason})`).join('; ')}`);
      }
      const merged = await loadChangeset(db, s.id, cs.id);
      const git = await finishInGit(app, s, merged, { id: actor.id, name: actor.name, email: actor.email });
      return { ...(await featureView(merged)), git };
    }),
  );

  return server;
}

// Auth: token from browser login (OAuth, Bearer) or, for scripts, login and password (HTTP Basic, login is email).
async function authenticate(db: Db, header: string | undefined) {
  const [scheme, value] = header?.split(' ') ?? [];
  if (!value) throw unauthorized();
  if (scheme?.toLowerCase() === 'bearer') {
    const found = await findTokenUser(db, value);
    if (!found) throw unauthorized();
    return found;
  }
  if (scheme?.toLowerCase() !== 'basic') throw unauthorized();
  const decoded = Buffer.from(value, 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep < 0) throw unauthorized();
  return checkCredentials(db, decoded.slice(0, sep), decoded.slice(sep + 1));
}

export const mcpRoutes: FastifyPluginAsync = async (app) => {
  app.post(
    '/mcp',
    { config: { rateLimit: { max: app.config.loginRateLimit * 6, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const u = await authenticate(app.db, request.headers.authorization).catch((err) => {
        // The MCP client finds browser login via this header.
        if (err instanceof HttpError && err.statusCode === 401) {
          reply.header('www-authenticate', `Bearer resource_metadata="${baseUrl(request)}/.well-known/oauth-protected-resource"`);
        }
        throw err;
      });
      if (u.mustChangePassword) throw new HttpError(403, 'password_change_required', 'Change your password first');

      const server = buildMcpServer(app, u);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      reply.hijack();
      reply.raw.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    },
  );

  // No streaming notifications and no sessions: GET and DELETE are not supported.
  const notAllowed = async (_: unknown, reply: { status: (c: number) => { send: (b: unknown) => unknown } }) =>
    reply.status(405).send({ error: 'method_not_allowed', message: 'Use POST' });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
};
