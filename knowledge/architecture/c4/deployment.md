---
id: KB-ARCH-006
title: "C4 Deployment Views: Source Host, Docker and Desktop"
domain: architecture
kind: subsystem
status: active
summary: Deployment topologies for source, Docker, private and managed Server installations and the unsigned desktop package.
updated: 2026-12-29
code_refs:
  - architecture/structurizr/model/deployment.dsl
  - docker/Dockerfile
  - docker/compose.yaml
  - docker/server/compose.yaml
  - docker/server/nginx.conf
  - docker/server/remote.yaml
  - docker/server/vps/edge.yaml
  - src/gateway/internet-access.ts
  - scripts/stage-tunnel.mjs
  - docker/server/cloud/operator.mjs
  - docker/server/cloud/host.mjs
  - src/gateway/server-access.ts
  - src/gateway/main.ts
  - src/shell/main.ts
  - scripts/package-desktop.mjs
related:
  - KB-ARCH-001
  - KB-ARCH-002
tags:
  - c4
  - architecture
  - deployment
  - docker
---

# C4 Deployment Views: Source Host, Docker and Desktop

Structurizr views: `deploy-native`, `deploy-docker` and `deploy-desktop` ([deployment.dsl](../../../architecture/structurizr/model/deployment.dsl)).

## 1. `NativeHost`: macOS arm64 and Linux x64 from source

- **Host requirements:** Node.js 24 (`>=24.22.0 <25`), npm, Git, and a supported ACP provider. Contributor use only; there is no installer, updater or uninstaller.
- **Supervision:** None. The backend is a foreground process (`node dist/gateway/main.js`, or `npm run dev`) and runs only while that process runs. Code60 registers no `launchd` or `systemd` service.
- **Process layout:** Gateway binds `127.0.0.1` on the loopback port it used last (kept in `last-port.json`), or an ephemeral one when that port is taken, and spawns bounded child processes as needed (ACP harnesses, MCP sidecar/adapters, Memory and Codebase Index IPC workers, `credential-helper`, `code60-pty`).
- **Private storage:** Mode `0700`/`0600` directories under `$XDG_CONFIG_HOME/code60`, `$XDG_DATA_HOME/code60`, and `$XDG_STATE_HOME/code60`, plus user-selected Git repos and SQLite databases.
- **Optional LAN ingress:** Localhost-only Remote Access (Beta) binds a second HTTP listener on the host's primary RFC1918 IPv4 address using the same gateway port.

## 2. `DockerContainer` — `mjholliday/code60` (Linux x64)

- **Base image:** Digest-pinned `node:24.22.0-bookworm-slim` (`linux/amd64`, Debian glibc + `libgomp1` for bundled ONNX CPU embeddings), running as non-root user `node` under `/usr/bin/tini`.
- **Entrypoint & port:** `/usr/local/bin/code60-gateway serve` (`dist/gateway/container.js`, named by absolute path because `PATH` starts with the writable `/home/node/.local/bin`) listens on container port `6060` (`CODE60_BIND=0.0.0.0`, `CODE60_WORKSPACE_ROOTS=/workspaces`), published strictly to host loopback `127.0.0.1:${CODE60_HOST_PORT:-6060}:6060`.
- **Persistence:** Named volume `code60-home:/home/node` preserves databases, Relay state, MCP configs, and provider logins; host project folders bind-mount to `/workspaces`.
- **Health & pairing:** Container `HEALTHCHECK` runs the gateway `health` command through absolute paths with `OPENROUTER_API_KEY` removed; operators enable/manage pairing via `docker exec ... code60 pairing ...`.
- **Code60 Agent key:** Optional `OPENROUTER_API_KEY` in the container environment. Only `serve` receives it: the backend takes it out of its environment at startup, holds it in memory, and injects it only into the catalog `code60` command, which in turn removes it from its own environment before starting tools or MCP servers. Every other launcher and the health check drop it. It is never written to the `code60-home` volume, and changing it requires recreating the container.
- **GitHub sign-in:** The container has no keychain, so with consent GitHub sign-in is kept in a private file in the `code60-home` volume and survives container restarts, or, if the person chooses **Sign In Until Restart**, in backend memory only.

## 3. `DesktopPackage`: macOS arm64, Linux x64 and Linux arm64 (unsigned, not released)

Structurizr view: `deploy-desktop`. Built by `npm run package:desktop` and smoke-tested nightly by `.github/workflows/desktop.yml`; see [desktop packages](../../operations/distribution/desktop.md).

- **Shell:** Electron runs `app.asar`, which holds only the bundled shell. Its window loads the Gateway's loopback origin and nothing else.
- **Backend:** The same payload tree the Docker image is built from, under `resources/backend`, run by the Node.js shipped under `resources/node` as a separate owned process.
- **Supervision:** The shell starts the backend, restarts it a bounded number of times, and stops it on Quit. There is no OS service and no container; starting at login is an opt-in login item.
- **Windows:** x64 and arm64 are built as a per-user installer and taken through install, launch, quit and uninstall by the same workflow.
- **Not yet:** release signing and notarization, and updates.

The [temporary Desktop link](../../operations/distribution/remote-setup.md) starts a separate loopback listener. A pinned helper connects outward to Cloudflare. By default, Desktop allows one email-only pairing per new link. Other browsers need Desktop approval or a one-time key. The owner can turn off email-only pairing before starting a link. Email-only pairing requires the private per-launch Host override from the packaged helper, exact original host and matching Origin on the WebSocket. Code60 restores the original host only on a matching private hop. A direct connection to loopback cannot claim the grant with the public hostname. The page opens a same-origin WebSocket after email verification and before the main bundle loads. Text messages carry numbered requests and replies for a fixed set of browser API routes. Binary messages carry live events. The gateway checks the local grant or key, session and page authority. Only the requesting socket can receive the approval. The numbers grant no access. The socket closes after five minutes without pairing or session authentication. Reconnecting requires a valid edge login. No management, development assets, remembered LAN credentials or previews cross this listener. Shutdown or helper loss closes the sockets and revokes the associated sessions.

## 4. `PrivateServer` — Portable Server

The `deploy-server` view shows a paired browser, NGINX or Caddy and a Linux x64 Server container on the same host as the proxy. The proxy alone publishes a port. It forwards browser operations and the unbuffered event stream over an internal Docker bridge. Server has separate outbound access for Git and providers. See the [operator guide](../../operations/distribution/server.md).

The gateway reports the pairing mode to the browser. Server requires a one-use 16-character proof from the private container CLI. A challenge signed with the installation key authorises operator commands. [Remote access](../../operations/distribution/server-remote.md) adds a mandatory client certificate at Caddy. Optional browser enrollment uses a secure HTTP-only cookie. The private device file stores hashes bound to the installation and origin. Reconnecting controllers refresh state before writing. Revocation invalidates outstanding codes, ends sessions and closes streams. LAN beta retains its six-digit code and remembered devices. Server rejects browser management and preview traffic. External Docker volumes retain the private home and projects across container replacement.

A third volume holds the operator record, mounted read-only by the gateway. The network-isolated storage command writes maintenance state and receipts. The launcher holds exclusive directory locks on home and projects. Backup and restore acquire the same locks. [Portable operations](../../operations/distribution/server-portable.md) use a separate encrypted transfer directory, unavailable to the application. Restored installations start with automatic work disabled until the operator confirms handover.

The [VPS overlay](../../../docker/server/vps/edge.yaml) replaces the private edge with Caddy automatic HTTPS and password authentication. The host owns operator credentials and schedules offline encrypted backups.

## 5. `AwsServer` — single-owner EC2

The [AWS profile](../../operations/distribution/server-aws.md) deploys the same digest as Portable Server. The `deploy-aws-server` view places the browser behind an HTTPS listener with invitation-only Cognito MFA. In v2, the sign-in page accepts all IPv4 clients unless the owner sets a trusted network. The load balancer uses private TLS to the host proxy. Only the proxy reaches the loopback publication. The private EC2 instance uses NAT for outbound access. IMDSv2 with a one-hop response limit and host packet filters isolate workloads from infrastructure credentials.

CloudFormation checks the operator's public zone before provisioning. A Systems Manager association gates completion on the mounted data volume, gateway, target health and authentication challenge. Session Manager carries private operator commands. The instance mounts one retained encrypted disk for home, projects, read-only runtime control, transfer data and the host-only signing key. Snapshot rotation and portable application exports have separate recovery procedures.

## 6. `CloudCompatibility` — private operator

The [Cloud rehearsal](../../operations/distribution/server-cloud.md) appears in `deploy-cloud`. A trusted operator reserves one Docker engine per owner in a private catalog. A separate loopback listener checks the verified owner's certificate before requesting a one-use proof from Server. Each VM has its own client CA, edge, storage and isolated workload network. Campaign execution and approvals use the existing gateway during operator outages.

A transfer drains and stops the source before copying an encrypted portable bundle to `PrivateServer`. The destination stays in maintenance until the source is permanently retired. The operator can instead cancel a pending move after the staged copy is discarded.
