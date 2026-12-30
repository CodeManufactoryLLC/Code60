# Code60

Code60 is a local browser application for orchestrating coding agents in parallel with Git worktrees, campaigns, reviews, local offline embeddings, scheduled jobs, and MCP server management.

- Source repository: https://github.com/CodeManufactoryLLC/code60
- License: Apache-2.0
- Architecture: `linux/amd64` (Debian 12 / Node 24 with bundled offline Jina INT8 CPU embeddings)

For a temporary Desktop link, a dedicated Linux VPS or AWS, start with [Remote setup](../knowledge/operations/distribution/remote-setup.md).

For paired browsers, see [Server setup](../knowledge/operations/distribution/server.md) and the [remote beta with client certificates](../knowledge/operations/distribution/server-remote.md). See [Portable Server](../knowledge/operations/distribution/server-portable.md) for maintenance, backups and upgrades.

For a self-hosted EC2 installation, see the [AWS launch and recovery guide](../knowledge/operations/distribution/server-aws.md). For a private fleet, see [Cloud compatibility and handover](../knowledge/operations/distribution/server-cloud.md).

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

## GitHub sign-in

A container has no keychain, so **Settings → GitHub → Sign In with GitHub** keeps the sign-in, with your consent, in an owner-only file in the `/home/node` volume, and it survives container restarts. Any program running in the container, agents included, can read that file, as it can read the providers' own logins there, so keep the volume private. Choose **Sign In Until Restart** to keep the sign-in in memory only; **Disconnect** deletes the file.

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
