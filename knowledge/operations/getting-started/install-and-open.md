---
id: KB-OPS-019
title: Install, Open, and Update Code60
domain: operations
kind: runbook
status: active
summary: Run the Docker image or a desktop preview, open the browser interface, control pairing and browser sessions, stop the backend, and update to a newer release.
updated: 2026-12-15
code_refs:
  - src/management/cli.ts
  - src/gateway/pairing.ts
  - docker/compose.yaml
related:
  - KB-OPS-012
  - KB-REF-009
  - KB-OPS-020
tags:
  - getting-started
  - install
  - pairing
  - updates
---

# Install, Open, and Update Code60

This is the first-run guide that used to live in the repository `README.md`. Platform support and requirements are in the [overview FAQ](../../reference/faq/overview-and-setup.md) (`KB-REF-009`); Docker options and security boundaries are in [Docker Hub Distribution](../distribution/docker.md) (`KB-OPS-012`).

## 1. Install and open

Run the Docker image, bound to your machine's loopback interface on port `6060`:

```sh
docker run --rm -it \
  --name code60 \
  -p 127.0.0.1:6060:6060 \
  -v code60-home:/home/node \
  -v "$HOME/projects:/workspaces" \
  mjholliday/code60:latest
```

Open `http://127.0.0.1:6060` in your browser. See the [Docker guide](../../../docker/README.md) for Compose, environment variables and security options.

Unsigned desktop previews for macOS, Windows and Linux are attached to each [GitHub pre-release](https://github.com/CodeManufactoryLLC/code60/releases). Your operating system warns before opening them, and they do not update themselves. On Windows, see [Code60 on Windows](../distribution/windows.md); for all desktop packages, see [desktop packages](../distribution/desktop.md).

## 2. Open a running backend

Inside the container, or in a source checkout, `code60 open` prints the address of the running backend and opens it. It never starts a backend.

- Each browser gets its own session. **Take control** explicitly replaces the current controlling window, and refresh reconnects the same tab. Confirmations waiting in the previous window move to the new one (`SEC-1.2.3`), and the previous window keeps its last page on screen, read-only, with **Take control** above it (`SEC-1.2.2`).
- Pairing codes are skipped by default. With pairing off, any browser on this computer can connect.

## 3. Require a pairing code

Enable pairing when you want an explicit local authorization step:

```sh
code60 pairing on
code60 pairing off
code60 pairing status
```

Changes ask for local confirmation; add `--yes` for an intended noninteractive change. The setting takes effect immediately when the backend is running: browser sessions reconnect and approved agents keep running.

When pairing is enabled, `code60 open` prints a single-use code valid for sixty seconds. Enter it in the browser. Restarting the backend requires a new code in that mode.

## 4. Background work and stopping

- Closing the browser keeps approved agents and scheduled jobs running.
- **Stop all** in Chat stops interactive work. **Stop Code60 Backend** stops interactive and scheduled work together.
- Scheduled jobs run only while Code60 is running, and your computer must be awake.
- `code60 status` is read-only: it reports the runtime and whether a backend is running, and never starts or repairs anything. There are no `service`, `setup`, `update` or `uninstall` commands.
- You can also stop the backend by stopping its container or process. Histories, databases, worktrees and settings are preserved. Only one backend can own application state, and uncertain work is never replayed.

## 5. Update

Code60 does not update itself. Pull a newer image and recreate the container, keeping the `code60-home` volume:

```sh
docker pull mjholliday/code60:latest
docker stop code60 && docker rm code60
```

Then start the new container with the same volume. The desktop previews do not update themselves yet: install a newer package over the old one, and your data is kept. The `code60` command handles local status and settings only; it cannot submit prompts or run agents.

## 6. Next steps

Connect a provider and open your first project with [First Provider and Project](first-provider-and-project.md) (`KB-OPS-020`). To use Code60 from another device on your network, see [Remote Access (Beta)](remote-access.md) (`KB-OPS-021`).
