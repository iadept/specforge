# Specforge

A documentation management system. Specforge keeps documentation as a tree of Markdown documents, makes it easy to edit, and mirrors it to git so that both people and AI agents in related projects work with plain files.

The documents live in PostgreSQL, which is the source of truth; git is its mirror. See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.

## Features

- **Projects and documents.** Any number of projects, each with its own document tree, a Markdown editor (visual and source modes) and version history.
- **Features .** A feature is branch from main, describe new functionality, edits in it are copied on write and don't touch `main` until the feature is done. Feature statuses: Draft → In progress → Done (merge into `main`). A feature can be updated from `main` and pushed to its own git branch.
- **Git sync.** Each project syncs `main` with GitLab or GitHub (gitlab.com, github.com or a self-hosted address such as GitLab self-managed or GitHub Enterprise), or with a git folder on the server (a bare or regular repository inside `GIT_LOCAL_ROOT`). GitLab and GitHub need a project access token (a bot or service account; requires `SECRETS_KEY`); a server folder needs none. Sync runs on demand. It also syncs branches: a branch in the repository that has no feature yet becomes a new Draft feature named after the branch, with the branch's file changes as its draft.
- **Templates.** Each project has Markdown templates that the editor toolbar inserts at the cursor.
- **MCP server** at `/mcp` for AI agents (Claude Code, Cursor and others): list projects, files and features, read files, view a feature's diff and change its status. Agents sign in through the browser (OAuth) or with HTTP Basic.
- **Users.** An administrator creates users; there's no self-registration and no per-project roles — every user has the same access.

## Usage

The version is returned by `GET /api/health` (no sign-in, also used by the Docker health check) and `GET /api/server-info`, and reported by the MCP server.

## TODO

- MCP more tools 
- Improve resolve merge conflicts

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

### Docker

```sh
export SECRETS_KEY=$(openssl rand -base64 32) \
       COOKIE_SECURE=true \
       PUBLIC_URL=https://docs.example.com
docker compose -f docker-compose.prod.yml up -d --build
```

PostgreSQL isn't published outside the compose network, so its password defaults to `specforge`; set `POSTGRES_PASSWORD` to change it (do this before the first start: the password is stored in the `pgdata` volume). No `.env` file is needed: the settings are container parameters (see [Configuration](#configuration)). `docker compose` takes them from its own environment, or from an optional `.env` next to the compose file. Keep `SECRETS_KEY` between restarts, otherwise saved project git tokens can't be decrypted.

The app listens on `127.0.0.1:3000`; put a reverse proxy with TLS (Caddy, nginx, Traefik) in front of it. Back up the `pgdata` volume. To use "Local git folder" projects, mount the repositories into the container and point `GIT_LOCAL_ROOT` at the mount.

To run the image on its own, pass the settings with `-e` (or `--env-file`); `DATABASE_URL` is the only required one:

```sh
docker run -d -p 3000:3000 -e DATABASE_URL=postgres://user:pass@db:5432/specforge -e COOKIE_SECURE=true ghcr.io/<owner>/specforge
```

### Without Docker

```sh
pnpm install --frozen-lockfile
pnpm build
NODE_ENV=production node apps/api/dist/server.js
```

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
