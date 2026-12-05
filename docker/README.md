# Code60

Code60 is a local browser application for orchestrating coding agents in parallel with Git worktrees, plans, reviews, local offline embeddings, scheduled jobs, and MCP server management.

- Source repository: https://github.com/CodeManufactoryLLC/code60
- License: Apache-2.0
- Architecture: `linux/amd64` (Debian 12 / Node 24 with bundled offline Jina INT8 CPU embeddings and the Laya FP32 decision model)

## Quick start

Run Code60 bound to your machine's loopback interface on port `6060`:

```sh
docker run --rm -it \
  --name code60 \
  -p 127.0.0.1:6060:6060 \
  -v code60-home:/home/node \
  -v "$HOME/projects:/workspaces" \
  mjholliday/code60:latest
```

Open `http://127.0.0.1:6060` in your browser. On first startup, Code60 automatically initializes its default SQLite database at `/home/node/.local/share/code60/databases/default.sqlite` inside the `code60-home` volume (preserving any existing database selection on restarts). Install and sign in to coding-agent providers directly from Code60's UI; databases, provider tools, and logins persist in the `code60-home` volume.

## Docker Compose

```yaml
services:
  code60:
    image: mjholliday/code60:${CODE60_IMAGE_TAG:-latest}
    platform: linux/amd64
    restart: unless-stopped
    ports:
      - "127.0.0.1:${CODE60_HOST_PORT:-6060}:6060"
    environment:
      CODE60_PORT: "6060"
      CODE60_ORIGIN: "http://127.0.0.1:${CODE60_HOST_PORT:-6060}"
      CODE60_WORKSPACE_ROOTS: "/workspaces"
      OPENROUTER_API_KEY: "${OPENROUTER_API_KEY:-}"
      CODE60_GITHUB_TOKEN: "${CODE60_GITHUB_TOKEN:-}"
    volumes:
      - code60-home:/home/node
      - "${CODE60_WORKSPACES:-./workspaces}:/workspaces"

volumes:
  code60-home:
    name: ${CODE60_HOME_VOLUME:-code60-home}
```

## Configuration

| Environment variable | Default | Description |
| --- | --- | --- |
| `CODE60_PORT` | `6060` | Listening port inside the container (`1`–`65535`). |
| `CODE60_BIND` | `0.0.0.0` | Container bind address (`0.0.0.0` or `127.0.0.1`). |
| `CODE60_ORIGIN` | `http://127.0.0.1:<CODE60_PORT>` | Exact browser origin allowed by strict `Host`/`Origin` checks. Set this if you map a different host port (for example `-p 127.0.0.1:8080:6060` with `CODE60_ORIGIN=http://127.0.0.1:8080`). |
| `CODE60_WORKSPACE_ROOTS` | `/workspaces` | Colon-separated absolute paths exposed to the browser workspace chooser. |
| `OPENROUTER_API_KEY` | *(unset)* | Optional OpenRouter API key for the built-in Code60 Agent. With it set, the agent is ready after every container start and the Providers page shows the key as set in the backend environment and read-only. |
| `CODE60_GITHUB_TOKEN` | *(unset)* | Optional GitHub personal access token for the read-only GitHub integration. With it set, GitHub is connected after every container start and the GitHub page shows the token as set in the backend environment and read-only. |
| `CODE60_IMAGE_TAG` | `latest` | *(Compose only)* Image tag pulled for `mjholliday/code60`. |
| `CODE60_HOST_PORT` | `6060` | *(Compose only)* Host loopback port mapped to container port `6060` and propagated to `CODE60_ORIGIN`. |
| `CODE60_WORKSPACES` | `./workspaces` | *(Compose only)* Host directory bind-mounted to `/workspaces`. |
| `CODE60_HOME_VOLUME` | `code60-home` | *(Compose only)* Named Docker volume mounted at `/home/node`. Pinning `name` ensures `docker compose` sessions share the same SQLite database and settings across folders and container recreations (including `docker compose down`). |

## Code60 Agent key

A container has no system keychain, so a key typed into the Providers page is kept in memory only and is lost when the container restarts. To keep the built-in Code60 Agent ready across restarts, pass the key in the container environment from a private file. Create that file outside any repository or mounted workspace, with the key typed at a hidden prompt so it never appears in your shell history:

```sh
(
  umask 077
  mkdir -p "$HOME/.config/code60"
  trap 'stty echo' EXIT
  printf 'OpenRouter API key: ' >&2
  stty -echo; IFS= read -r key; stty echo; echo >&2
  printf 'OPENROUTER_API_KEY=%s\n' "$key" > "$HOME/.config/code60/docker.env"
)
```

The file is created readable only by you. Then start Code60 with it:

```sh
docker run --rm -it --name code60 --env-file "$HOME/.config/code60/docker.env" \
  -p 127.0.0.1:6060:6060 -v code60-home:/home/node -v "$HOME/projects:/workspaces" \
  mjholliday/code60:latest
```

With Compose, pass the same file: `docker compose --env-file "$HOME/.config/code60/docker.env" up -d`. Never bake the key into an image.

Docker fixes a container's environment when the container is created. After changing the key, recreate the container (`docker compose up -d --force-recreate`, or remove it and run it again); restarting an existing container keeps the old key.

Code60 takes the key out of its own environment at startup, keeps it only in memory, never writes it to the volume or its logs, and passes it only to the built-in Code60 Agent, which removes it from its own environment before running any tool. Other providers, terminals and MCP servers do not inherit it, and the image's other commands and its health check drop it. Docker itself still holds the value: anyone who can run `docker inspect` or `docker exec` on the container can read it.

## GitHub token

The read-only GitHub integration has the same limit: a token typed into **Integrations → GitHub** is kept in memory only and is lost when the container restarts. To stay connected across restarts, add the token to the same private file as `CODE60_GITHUB_TOKEN`, again from a hidden prompt:

```sh
(
  umask 077
  mkdir -p "$HOME/.config/code60"
  trap 'stty echo' EXIT
  printf 'GitHub personal access token: ' >&2
  stty -echo; IFS= read -r token; stty echo; echo >&2
  printf 'CODE60_GITHUB_TOKEN=%s\n' "$token" >> "$HOME/.config/code60/docker.env"
)
```

Start or recreate the container with `--env-file` as above. A fine-grained token needs read access to Metadata, Pull requests, Issues and Checks of the repository.

Code60 treats this token like the Code60 Agent key: it takes the token out of its own environment at startup, keeps it only in memory, never writes it to the volume or its logs, and sends it only to `api.github.com`. Agents, providers, terminals, Git and MCP servers do not inherit it, and the image's other commands and its health check drop it. The GitHub page shows the token as read-only, with nothing to type and no Disconnect; a token set this way takes precedence over one entered in the browser. To change or remove it, edit the file and recreate the container. As with the key, anyone who can run `docker inspect` or `docker exec` on the container can read the value.

## Security and pairing

- Always publish the port to host loopback (`-p 127.0.0.1:6060:6060`) unless you intentionally place Code60 behind TLS on a trusted private network.
- Non-loopback `CODE60_ORIGIN` values automatically require a 60-second single-use pairing code and cannot turn pairing off.
- Enable or inspect pairing inside a running container:

```sh
docker exec code60 code60 pairing on --yes
docker exec code60 code60-gateway pair
```

- Private management routes (`/management/*`) accept container loopback connections only.
- The `/opt/code60` application directory is read-only at runtime; the container runs as the non-root `node` user under `tini`.

## Upgrading

Pull the newer image tag and recreate the container while keeping the `code60-home` volume:

```sh
docker pull mjholliday/code60:latest
docker stop code60 && docker rm code60
```

Then start the new container with the same `-v code60-home:/home/node` volume.
