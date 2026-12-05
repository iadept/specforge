# How try

## 1. Create doc repo in git(if not)

Service currently understands only markdown files with any structure

For  example we will be use a local repo (with path `/home/user/repo/doc`)

## 2. Start service

Create folder and `docker-compose.yml` inside

```yaml
services:
  app:
    image: ghcr.io/iadept/specforge:latest # pin the version if needed
    restart: unless-stopped
    depends_on: [postgres]
    ports: ["127.0.0.1:3000:3000"]          # put a reverse proxy with HTTPS in front
    environment:
      DATABASE_URL: postgres://specforge:specforge@postgres:5432/specforge
      GIT_LOCAL_ROOT: /repo # for local Git repo          
    volumes:
    - /home/user/repo:/repo # for local Git repo - replace PATH to your repo
  postgres:
    image: postgres:16
    restart: unless-stopped
    environment:
      POSTGRES_USER: specforge
      POSTGRES_PASSWORD: specforge
      POSTGRES_DB: specforge
    volumes: [pgdata:/var/lib/postgresql/data]
volumes:
  pgdata:
```

```bash
docker compose up -d
```

Open [http://127.0.0.1:3000/](http://127.0.0.1:3000/spaces/sf/docs/7fceda4a-3314-4b82-aba6-cb9f4b4ef55d/edit)

## 3. Configure project

1. Tap create project
2. Input any name, slug
3. Choice git integration` local git folder` folder `doc`
4. Tap Create project

## 4. Make first changes

1. Open project
2. Tap New feature
3. Input name
4. Optionally Edit description (AI agent can get it over MCP)
5. Create changes (create folder/file or change existing files)
6. Change status `In Progress `

## 5. Open your project with code

1. Add an MCP and log in within your Harness system.

```json
{
  "mcpServers": {
    "specforge": {
      "type": "http",
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

2. Open AI agent
3. Input make changes from $FEATURE_NAME , in future you may to create skill to work with update statuses... &#x20;
4. Enjoy =)

## 6. Merge documentation changes

1. &#x20;Open feature
2. Tap `Done`
3. All changes now in `main` branch, work finished!
