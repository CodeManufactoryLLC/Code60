---
id: KB-ARCH-006
title: "C4 Deployment Views: Source Host and Docker"
domain: architecture
kind: subsystem
status: active
summary: Deployment topologies for a macOS or Linux host running from source and the mjholliday/code60 Docker image.
updated: 2026-12-01
code_refs:
  - architecture/structurizr/model/deployment.dsl
  - docker/Dockerfile
  - docker/compose.yaml
  - src/gateway/main.ts
related:
  - KB-ARCH-001
  - KB-ARCH-002
  - KB-ARCH-008
  - KB-ARCH-011
tags:
  - c4
  - architecture
  - deployment
  - docker
---

# C4 Deployment Views: Source Host and Docker

Structurizr views: `deploy-native` and `deploy-docker` ([deployment.dsl](../../../architecture/structurizr/model/deployment.dsl)).

## 1. `NativeHost`: macOS arm64 and Linux x64 from source

- **Host requirements:** Node.js 24 (`>=24.22.0 <25`), npm, Git, and a supported ACP provider. Contributor use only; there is no installer, updater or uninstaller.
- **Supervision:** None. The backend is a foreground process (`node dist/gateway/main.js`, or `npm run dev`) and runs only while that process runs. Code60 registers no `launchd` or `systemd` service (`SEC-1.2.7`).
- **Process layout:** Gateway binds `127.0.0.1:0` (ephemeral loopback port) and spawns bounded child processes as needed (ACP harnesses, MCP sidecar/adapters, RAG/Memory IPC workers, `credential-helper`, `code60-pty`).
- **Private storage:** Mode `0700`/`0600` directories under `$XDG_CONFIG_HOME/code60`, `$XDG_DATA_HOME/code60`, and `$XDG_STATE_HOME/code60`, plus user-selected Git repos and SQLite databases.
- **Optional LAN ingress:** Localhost-only Remote Access (Beta) binds a second HTTP listener on the host's primary RFC1918 IPv4 address using the same gateway port (`SEC-1.4.*`).

## 2. `DockerContainer` — `mjholliday/code60` (Linux x64)

- **Base image:** Digest-pinned `node:24.22.0-bookworm-slim` (`linux/amd64`, Debian glibc + `libgomp1` for bundled ONNX CPU embeddings), running as non-root user `node` under `/usr/bin/tini`.
- **Entrypoint & port:** `/usr/local/bin/code60-gateway serve` (`dist/gateway/container.js`, named by absolute path because `PATH` starts with the writable `/home/node/.local/bin`) listens on container port `6060` (`CODE60_BIND=0.0.0.0`, `CODE60_WORKSPACE_ROOTS=/workspaces`), published strictly to host loopback `127.0.0.1:${CODE60_HOST_PORT:-6060}:6060`.
- **Persistence:** Named volume `code60-home:/home/node` preserves databases, Relay state, MCP configs, and provider logins; host project folders bind-mount to `/workspaces`.
- **Health & pairing:** Container `HEALTHCHECK` runs the gateway `health` command through absolute paths with `OPENROUTER_API_KEY` and `CODE60_GITHUB_TOKEN` removed; operators enable/manage pairing via `docker exec ... code60 pairing ...`.
- **Code60 Agent key:** Optional `OPENROUTER_API_KEY` in the container environment. Only `serve` receives it: the backend takes it out of its environment at startup, holds it in memory, and injects it only into the catalog `code60` command, which in turn removes it from its own environment before starting tools or MCP servers. Every other launcher and the health check drop it. It is never written to the `code60-home` volume, and changing it requires recreating the container (`SEC-4.2.18` to `SEC-4.2.20`).
- **GitHub token:** Optional `CODE60_GITHUB_TOKEN` in the container environment, handled the same way: only `serve` receives it, the backend holds it in memory for the read-only GitHub integration and sends it only to `api.github.com`, and it is never written to the volume (`SEC-4.5.1` to `SEC-4.5.3`).

## 3. Planned: Desktop Packages

Both deployments above are being replaced by Electron desktop packages for five targets (`KB-ARCH-008`, `KB-ARCH-011`). In that deployment the app supervises the backend itself, with no OS service and no container. It is not built yet and has no Structurizr view; the view and this page change in the pull request that adds the shell (`CON-3.1.2`).
