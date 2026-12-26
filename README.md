# Specforge

A documentation management system. Specforge keeps documentation as a tree of Markdown documents, makes it easy to edit, and mirrors it to git so that both people and AI agents in related projects work with plain files.

The documents live in PostgreSQL, which is the source of truth; git is its mirror.

## Features

- **Projects and documents.** Any number of projects, each with its own document tree, a Markdown editor (visual and source modes), version history and full-text search over document names and text (in `main` and in feature drafts).
- **Features .** A feature is branch from main, describe new functionality, edits in it are copied on write and don't touch `main` until the feature is done. Feature statuses: Draft → In progress → Done (merge into `main`). A feature can be updated from `main`. Features live only in Specforge: they have no git branches, and reach git when they are merged into `main` and `main` is synced.
- **Git sync.** Each project syncs `main` with GitLab or GitHub (gitlab.com, github.com or a self-hosted address such as GitLab self-managed or GitHub Enterprise), or with a git folder on the server (a bare or regular repository inside `GIT_LOCAL_ROOT`). GitLab and GitHub need a project access token (a bot or service account; requires `SECRETS_KEY`); a server folder needs none. Sync runs on demand; only `main` is synced, and marking a feature Done pushes `main` right away.
- **Templates.** Each project has Markdown templates
- **MCP server** at `/mcp` for AI agents (Claude Code, Cursor and others): list projects, CRUD folder and files, full-text search over files (`search_files`), view/edit features and diff
- **Users.** An administrator creates users; there's no self-registration and no per-project roles — every user has the same access.

## Current status

It is used for my own projects (including this one) as well as those of my friends. If you decide to use this project in your own work, please "star" it — that will prompt me to provide support and test all migrations. I also welcome any feedback or suggestions.

## Usage

See [how try](HOW_TRY.md)

The version is returned by `GET /api/health` (no sign-in, also used by the Docker health check) and `GET /api/server-info`, and reported by the MCP server.

## TODO

- Improve internal history
- Improve sync button with merge strategy for Done feature
- Improve resolve merge conflicts
- Feature comments for user and AI work progress
- Backup/export data

## Development

Requires Node.js 22+, pnpm and Docker.

```sh
cp .env.example .env
docker compose up -d          # PostgreSQL 16 with the specforge and specforge_test databases
pnpm install
pnpm dev                      # API on :3000, UI on http://localhost:5173
```

The API applies migrations on start. Until there's at least one user, the UI shows a form to create the administrator instead of the login page.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm test` | Unit tests and API integration tests on the `specforge_test` database |
| `pnpm typecheck` | Type-checks all packages |
| `pnpm build` | Builds the API (`apps/api/dist`) and the UI (`apps/web/dist`) |
| `pnpm db:generate` | Creates a migration after editing `apps/api/src/db/schema.ts` |
| `pnpm db:migrate` | Applies migrations without starting the server |
| `pnpm db:reset` | Deletes all data in `DATABASE_URL` and re-applies migrations; asks for confirmation (`--yes` skips it). Refuses to run with `NODE_ENV=production` |

## Deployment

The API serves the built UI itself, so production is a single Node.js process plus PostgreSQL.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | — | PostgreSQL connection string (required) |
| `PORT` | `3000` | HTTP port |
| `COOKIE_SECURE` | `false` | Set to `true` behind HTTPS |
| `SESSION_TTL_DAYS` | `14` | Session lifetime |
| `LOGIN_RATE_LIMIT` | `10` | Login attempts per minute per client |
| `PUBLIC_URL` | from the request | External URL; MCP clients use it to find the browser login |
| `SECRETS_KEY` | — | 32 bytes in base64; encrypts project git tokens. Without it the GitLab/GitHub integration is off |
| `GIT_LOCAL_ROOT` | — | Directory with git repositories on the server. Without it "Local git folder" projects are off |

## Versioning and releases

To release:

1. Run `pnpm version:set 0.2.0`. It updates every `package.json` and `packages/shared/src/version.ts`.
2. Add a `## [0.2.0] - <date>` section with the changes at the top of `CHANGELOG.md` (tests fail until it's there).
3. Commit and push a tag: `git tag v0.2.0 && git push origin v0.2.0`.

The tag runs the release workflow: it checks that the tag matches the version, publishes the Docker image to `ghcr.io/<owner>/specforge` as `0.2.0`, `0.2` and `latest` (pre-releases like `0.3.0-beta.1` don't move `latest`), and creates a GitHub release with the changelog section.

## License

[MIT](LICENSE)
