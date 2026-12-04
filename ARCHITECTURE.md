# Specforge: architecture

## Key decisions

- **The DB is the source of truth.** The git repository is its mirror for people and agents. Edits coming from git are accepted as proposals into a draft, and in a conflict the DB wins.
- **There are multiple projects, each with its own tree and a single documentation repository**: on GitLab, on GitHub, or a git folder on the server. Only the system's service account pushes to `main` (protected branch).
- **Sync with git is on demand (by button).** Saving in the UI does not create commits.
- **Every tree node has a stable UUID in the DB**, but it is not written to files: git holds only the document text, and a node is identified by its file path. Renames and moves made in the UI are pushed as file moves; those made in git are treated as a deletion plus a new document.
- **A feature draft (changeset) is a layer of edits on top of a base snapshot**, not a full copy of the tree. Only the affected documents are copied.
- **Handing off to development = creating a git branch** from the commit the draft was started from. One feature = one code repository.
- **AI works with files in the submodule and with the system's MCP server**, but never writes directly to `main`.
- **Stack:** TypeScript + PostgreSQL.

```mermaid
flowchart TB
  UI["Web UI<br/>tree, editor, diff, drafts and review"]
  AG["AI agents<br/>Claude Code, Cursor, etc."]
  API["API and MCP server<br/>tree, revisions, drafts,<br/>search_docs, propose_change"]
  CODE["Code repository<br/>docs/ = submodule, points to the feature branch in a feature"]
  DB[("PostgreSQL<br/>nodes, revisions, snapshots,<br/>drafts, queue, search")]
  SYNC["Git Sync<br/>push by button, branch import,<br/>diff3 merge"]
  DOCS["Documentation repository (GitLab)<br/>main (protected) + feature branches"]

  UI -- REST --> API
  AG -- MCP --> API
  AG -- edit files in docs/ --> CODE
  API --> DB
  API --> SYNC
  SYNC <--> DB
  SYNC <--> DOCS
  CODE <-- submodule --> DOCS
```

Neither the UI nor agents write to git bypassing Git Sync: it is the only component that pushes snapshots from the DB and pulls other people's commits back into the DB.

## Data model

The tree is stored as an adjacency list (`parent_id`), and content as immutable revisions. Any tree state can be restored from a snapshot, and each snapshot is linked to a git commit.

| Table | Key fields | Purpose |
| --- | --- | --- |
| `space` | id, name, slug, git_provider (gitlab / github / local), git_host_url, gitlab_project_id, github_repo, local_repo_path, git_url, default_branch | Project: its own tree and its own documentation repository; all other tables reference space_id |
| `node` | id (UUID), space_id, kind (folder / doc), created_at | Stable node identity, unchanged by renames |
| `blob` | sha256, body (md) | Content-addressed by hash, no duplicates stored |
| `node_version` | node_id, parent_id, slug, sort_key, blob_sha, meta (jsonb), author_id | One version of a node: where it lives, what it is called, what it contains |
| `snapshot` | id, space_id, parent_snapshot_id, git_sha, author_id, created_at | State of the whole tree, 1:1 with a commit in `main` |
| `snapshot_entry` | snapshot_id, node_id, node_version_id | Which node versions belong to the snapshot |
| `changeset` | id, space_id, title, status, base_snapshot_id, code_repo_url, git_branch, head_git_sha, ticket_url, author_id | Feature draft |
| `changeset_change` | changeset_id, node_id, op (create / update / move / delete), base_version_id, new_version_id | Edit to a single node in a draft |
| `rejected_change` | changeset_id, node_id, git_sha, blob_sha, status | A version from git that lost a conflict; can be accepted manually |
| `sync_state` | space_id, branch, last_synced_sha, ignored | Up to which commit the DB and git match; ignored branches |

The current tree = the latest `main` snapshot plus edits saved in the UI but not yet pushed. This working state is stored in the `node_current` table (current `node_version_id`, path, tsvector for search): each save writes a new immutable `node_version` and repoints `node_current` to it, and the "Sync" button turns `node_current` into a new snapshot and commit. Deletion removes the node from `node_current`; the version history remains. A draft's tree = its base snapshot + `changeset_change` on top.

**How a node maps to a file.** The path is built from the ancestors' slugs: a folder is a directory with `index.md`, a document is `<slug>.md`. The file contains only the document text, no front-matter. A node has no separate title: its name in the UI is the file name (slug: Latin letters, digits and hyphens; an entered name such as the Russian for "SBP payments" is transliterated to `oplata-po-sbp`). Beyond the file, the DB stores only node order, which does not go to git.

## DB and git sync

Changes live in the DB and are synced with git only via the "Sync" button in a project or a draft; saving in the UI does not create commits. Sync is performed by a single service (Git Sync) with a bare clone of the repository, one operation per branch at a time. The reconciliation point is `sync_state.last_synced_sha`.

**Hosting.** Each project has its own integration: the hosting provider (`space.git_provider`), its address (`space.git_host_url`; empty means gitlab.com or github.com), the repository and an access token. Sync talks to the repository through a single interface (`sync/repo.ts`: branch head, files, commit comparison, committing a set of edits), backed by three implementations:

- **GitLab**: REST API v4, a commit in a single `POST /repository/commits` request.
- **GitHub** (or GitHub Enterprise): REST API; the commit is built via the Git Data API (tree → commit → branch update without force), and in an empty repository the first file is added via the Contents API. The diff between commits is computed by comparing trees, because compare returns at most 300 files.
- **Git folder on the server**: a bare or regular repository inside `GIT_LOCAL_ROOT`, using the system `git`. The commit is built in a temporary index, and the branch is moved with `update-ref`, checking the previous value. If the branch is checked out in a working copy, it is updated with `merge --ff-only`; uncommitted changes in the same files stop the sync. No token is needed; only an administrator can set the path.

When the repository is changed in the project settings, `sync_state` is reset: the next sync reconciles the whole tree from scratch.

**The project's "Sync" button** syncs `main` with the default branch through the hosting API using the project token (directly for a git folder): it first pulls new commits from the branch into `main`, then pushes `main`'s edits in a single commit authored by whoever pressed the button. Files are matched to nodes by path. Changing only the order does not change any file and creates no commit. Files that don't look like documents (README.md, images) are left untouched. Feature branches are written only by feature sync. After that the project sync looks at the repository's other branches: each branch that no feature is linked to (`changeset.git_branch`) becomes a new Draft feature titled with the branch name, based on the current `main`; its draft is the branch's files that differ from the default branch (files changed, added and deleted). A branch that can't be imported is reported in the sync result and retried on the next sync; existing features are not touched.

**The feature's "Sync" button** does two steps in a single operation. First it pulls new commits from the branch (git → DB), then pushes the accumulated edits in a single commit on behalf of whoever pressed the button (DB → git). The push checks that the remote branch is still at the expected commit; if someone pushed in the meantime, the operation repeats the first step. The UI shows how many edits are waiting to be pushed and how many new commits are waiting to be imported.

**Reverse sync.** A developer or AI can update documentation directly in a git branch. On the "Check git" button, Git Sync fetches and compares each branch with its `last_synced_sha`. A push webhook only highlights that git has something new and changes nothing in the DB.

- **The branch has a draft.** New commits are shown in it as incoming edits and are applied on sync.
- **The branch has no draft.** The branch goes into the "Branches without a feature" list, and the system offers to import it as a feature. If accepted, a draft is created from the branch's `merge-base` with `main`, the difference becomes its edits, and the branch is linked to the draft (status `in_development`). The import can be declined, in which case the branch is marked as ignored (`sync_state.ignored`).

On import, files are matched to nodes by path, and each sync creates a snapshot linked to a commit:

- A file at a new path: a new node with the same name.
- A file at a known path: a new version of the same node; the order is kept from the DB.
- A file moved in git: the old node is deleted and a new node is created; the old node's history stays in the DB but does not carry over to the new one.
- Non-md files (images, diagrams) are stored as node attachments; in git they live next to the document in `_assets/`.

**Conflicts: the DB wins, but nothing is lost.** Only the service can push to `main`, so conflicts are possible only in a feature branch: someone pushed to `<slug>` while the same document was being edited in the UI. Import performs a three-way merge (`git merge-file`, base = the version at `last_synced_sha`): whatever merges cleanly goes into the draft. Conflicting hunks are resolved in favor of the DB, and the git version is saved in `rejected_change` as a "rejected proposal" that can be accepted manually. Then the service commits the resulting DB state to the branch as a regular commit on top, without rewriting history.

## Feature lifecycle

A draft lives only in the DB while the feature is being specified; on handoff to development it gets a git branch and from then on is synced with it by button until merge.

1. **Draft (`draft`).** "New feature" creates a `changeset` with `base_snapshot_id` = the current `main`. The first edit to a document copies its version into the draft (copy-on-write); the rest of the tree is read from the base. Nodes can be created, moved and deleted. While a feature is in `draft`, it can be deleted entirely along with its edits: any user can do this. `main` is unaffected.
2. **Review (`review`).** Per-document diff of the draft against the base, line comments, approval. If `main` has moved ahead, the feature page shows how many documents changed in it, and the "Update from main" button rebases the draft: the base becomes the current `main`, the feature's edits are carried over on top via a three-way merge, and those that match `main` disappear. On conflict, the draft is left unchanged.
3. **In development (`in_development`).** The "Hand off to development" button creates a `<slug>` branch (named after the feature) from the base snapshot's `git_sha` and writes a commit to it with all of the draft's edits. The branch name matches the branch in the code repository so they are easy to link. From then on, edits in the UI accumulate in the DB and go to the branch via the "Sync" button, and commits from developers and AI in the branch are pulled into the draft by the same button.
4. **Merged (`merged`).** When the feature is ready, the draft is merged into `main` with a button in the UI. The DB creates a new snapshot, the service commits it to `main`, and the draft and the associated GitLab MR are closed. The MR exists only for viewing the diff in GitLab; it cannot be merged there. Without development (a text-only edit), the draft can be merged right after review. Currently, merging applies the feature's edits to the working state of `main`, and they go to git via the project's "Sync" button. If a node was also changed in `main` after the feature started, fields and text are merged three-way (base = the version at feature start); overlapping edits are a conflict, in which case the merge changes nothing and shows the conflicting files.
5. **Abandoned (`abandoned`).** The draft and the branch are archived; `main` is unchanged.

While a feature is in development, the submodule in the code's feature branch points to a commit from the documentation's `<slug>`. After the merge, the submodule pointer is moved to `main`; this can be automated with a CI check in the code MR.

## Submodule and AI agents

The documentation repository is added to each project as `docs/` (`git submodule add <url> docs`), and the agent sees it as regular files. To make things convenient for the agent, the system itself maintains at the repository root:

- `AGENTS.md` (and `CLAUDE.md` linking to it): how the documentation is organized, editing rules, and that writing to `main` is not allowed.
- `INDEX.md` (a format in the spirit of `llms.txt`): an auto-generated table of contents with the path and a one-line description for each document. The agent reads it first and opens only what it needs.
- In the code repository, one line in `AGENTS.md` is enough: "Documentation is in `docs/`, start with `docs/INDEX.md`".

**Reading.** An agent in a code feature branch sees the documentation of exactly that feature, because the submodule points to `<slug>`. This is the specification it writes code against.

**Writing.** Two paths, both ending in a draft rather than in `main`:

- Via git: the agent edits files in `docs/`, commits and pushes to `<slug>` of the documentation repository; the edits get into the draft on the next sync, and people see them in the UI as a diff.
- Via the system's MCP server: `search_docs`, `get_doc`, `list_tree`, `propose_change` (creates or extends a draft), `get_changeset`. Suitable for agents without git access and for searching all documentation, including other drafts.

Protection of `main` on the GitLab side plus a CI linter (broken links, file names) guarantee that agent edits reach accepted documentation only through review.

## Users and permissions

Users are created by an administrator; there is no self-registration. There are no project roles: all users have the same access: they see all projects, create and configure them, edit `main` and drafts, merge features and sync with git. Every edit has an author both in the DB and in the git commit.

1. **Deployment.** While the system has no users, the UI offers to create the first administrator instead of logging in (`POST /api/setup`; once the first user exists, the route is closed).
2. **The administrator** differs from others only in managing users: creates them (email and password are set at creation), blocks them, resets passwords, and can log in as a user ("Log in as"). Only the administrator can also assign a server git folder to a project: it is a path on the server's disk, not a project setting.
3. **A user** receives a login and password from the administrator and can change the password in their profile. There are no emails or invitations in the MVP. Login is by email and password; GitLab login can be added later, but only for already created users.
4. **Project access token.** Any user can add a GitLab or GitHub token in the project settings, for a bot or service account (GitLab: `api` scope; GitHub: classic with `repo` scope or fine-grained with Contents access). Sync uses it to read and write the repository, while the commit author is whoever pressed the button. The server verifies the token against the project's hosting and stores it in the `space_git_token` table, encrypted with the `SECRETS_KEY` key (AES-256-GCM); the token is never returned to the browser, and users only see whose it is. When the hosting provider or its address changes, the token is deleted.

New tables in the data model:

| Table | Key fields | Purpose |
| --- | --- | --- |
| `user` | id, email, name, password_hash (argon2), is_admin, status (active / blocked), must_change_password, gitlab_user_id (optional) | User account, created by the administrator (the first one via the first-run form in the UI) |
| `session` | id (sha256 of the token), user_id, impersonator_id, expires_at | Login session; the token itself lives only in an httpOnly cookie. impersonator_id is the administrator logged in as the user |
| `api_token` | id, user_id, space_id, kind (personal / agent), scopes, token_hash, last_used_at | Access for MCP and scripts; an agent works with its own token |
| `template` | id, space_id, name, body, created_at, updated_at | Project templates: Markdown that the editor inserts at the cursor position |
| `changeset_review` | changeset_id, user_id, verdict (approve / request_changes), created_at | Draft approvals |
| `comment` | id, changeset_id, node_id, anchor, author_id, body, resolved_at | Comments on document lines |

Authorship: `node_version`, `changeset` and `snapshot` store `author_id`. In a git commit, author = the user, committer = the service account. On import, the commit author is matched to a user by email; an unknown author is stored as "external".

## Stack

TypeScript on the backend and frontend, and PostgreSQL as the only storage: one language for the API, sync and the MCP server, while the queue, search and vectors live in a single DB.

| Part | Choice | Why |
| --- | --- | --- |
| API | Node.js + Fastify (or NestJS), Drizzle ORM | Simple, typed, types shared with the frontend |
| DB | PostgreSQL 16 | jsonb for metadata, tsvector for search, pgvector for semantic search later |
| Queue | pg-boss | Sync jobs in the same DB, no Redis |
| Git | System `git` CLI over a bare clone | More reliable than isomorphic-git on large repositories, has `merge-file` for diff3 |
| Git hosting | GitLab (REST API + webhooks) | Push webhooks, protected branches, MRs for viewing |
| Frontend | React + Vite, tree on dnd-kit | Node drag-and-drop, editor and diff |
| Editor | Milkdown (WYSIWYG over Markdown) + CodeMirror for source mode | Markdown remains the source, no conversion losses |
| Markdown | remark / unified | Link parsing, linter |
| AI | MCP server on `@modelcontextprotocol/sdk` | Works with Claude Code, Cursor and other agents |
| Login | Email + password (argon2), cookie sessions; GitLab OAuth later, optionally | Users are created by the administrator, no dependency on GitLab accounts |

## MVP plan

The plan goes from one-way push to full two-way sync: each stage is useful on its own.

1. **Foundation.** DB schema, administrator at deployment, projects, users, password login.
2. **Tree and editor.** Node CRUD, drag-and-drop, Markdown editor, document version history.
3. **Push to git.** The "Sync" button: new `main` state = a commit, files without front-matter, auto-generation of `INDEX.md` and `AGENTS.md`. From this point the repository can be attached as a submodule and given to AI for reading.
4. **Import from git.** The "Check git" button, a list of branches without a feature with an import offer, matching by path, initial load of an existing documentation repository.
5. **Feature drafts.** Changeset with copy-on-write, diff and review, merge into `main`, rebasing with a three-way merge.
6. **Handoff to development.** Creating the feature branch `<slug>`, syncing the branch and the draft by button, merging from the UI, a simple CI check of the submodule pointer in the code repository.
7. **MCP server.** Search, reading and `propose_change` for agents.

Beyond the MVP: real-time collaborative editing (Yjs), semantic search, fine-grained per-section permissions, emails and invitations, GitLab login.

## Decisions made

- Stack: TypeScript.
- DB: PostgreSQL.
- Source of truth: the DB.
- Git hosting: GitLab.
- Multiple projects, each with one documentation repository.
- One feature = one code repository.
- No project roles, all users are equal; the administrator only manages users. The first administrator is created in the UI on first launch, then creates users and sets their passwords.
- Sync with git is on demand (by button); the system offers to import branches without a feature.
