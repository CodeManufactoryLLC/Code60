---
id: KB-OPS-024
title: Code60 Server remote beta
domain: operations
kind: runbook
status: active
summary: Require client certificates at Caddy, manage browser access, recover operator control and verify reconnect behaviour.
updated: 2026-12-29
code_refs:
  - docker/server/remote.yaml
  - docker/server/Caddyfile
  - src/gateway/server-access.ts
  - src/renderer/server-devices.tsx
  - test/server-private.e2e.ts
related:
  - KB-OPS-023
  - KB-OPS-025
  - KB-ARCH-006
tags:
  - deployment
  - security
  - server
---

# Code60 Server remote beta

One owner controls an installation. For remote use, replace the private NGINX listener with Caddy. Caddy requires a trusted client certificate **before any application route**. Code60 separately requires pairing. Anyone with control can execute commands and read the owner's files. Use a dedicated, patched host, trusted workloads and a private management channel. Never expose the Docker API or gateway port 6060. This is a beta.

## Choose the remote proxy

1. Follow [Server installation](server.md) through the image build. Use a dedicated hostname and a server certificate trusted by all clients. Configure the exact external HTTPS origin. Bind only to loopback or a private address. For a routed host, forward the same external port only to the Caddy listener and restrict source networks where possible. Keep inbound access closed until you have tested the gateway.
2. Obtain a **dedicated client CA** and issue a separate, short-lived TLS client certificate with a private key for each trusted device. Install the client identity in that device's browser or OS certificate store. Protect its private key. Never use a public root bundle or a shared enterprise CA that admits unrelated users. Keep the CA signing key off the Server. Set `CODE60_CLIENT_CA` in `docker/server/.env` to the absolute path to the public CA certificate in PEM format. Only Caddy mounts it.
3. Substitute this function for the private installation's `server_compose` function. Keep the `server_access` function and all subsequent installation steps. The overlay replaces the proxy, so there is no second unauthenticated listener. Keep both files in every command.

```sh
server_compose() {
  docker compose --env-file docker/server/.env -p code60-server \
    -f docker/server/compose.yaml -f docker/server/remote.yaml --profile server "$@"
}
```

4. When converting an existing installation, block inbound traffic, stop the old proxy and wait for active jobs to finish. Retain both volumes. For the Stage 1 preview, add an operator key, build the new image and replace the old image ID. Pull the new proxy and recreate the services. Never create replacement volumes on an upgrade.
5. Verify the actual hostname from a client without a certificate. The TLS handshake must fail, even for `/api/connection`. From an authorised browser, choose the client certificate. Verify the name, address and pairing prompt before requesting a code. Confirm a fresh browser without enrollment cannot enter the workspace. Check `/management/status` returns 403 with a client certificate. Reopen only the intended network path.

The [Caddy TLS policy](https://caddyserver.com/docs/caddyfile/directives/tls#client_auth) requires verification against the configured CA. The [reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) keeps Host, Origin, browser request metadata and Code60 session headers. It discards incoming forwarding and identity claims. The gateway independently checks the browser origin and authority. Keep event streams unbuffered and never retry mutations. If a certificate is lost, revoke the Code60 device too. This example has no per-certificate revocation list. Replace the trusted CA and reissue the remaining client certificates to invalidate an unexpired client identity immediately. Recreate the proxy to close existing connections.

## Manage access

Use **Workspace → Server access** to see the current controller, tab-only and remembered devices, and last connection times. **Sign out** ends that device's sessions, including other tabs using its enrollment. **Revoke device** removes another device. **Revoke all devices** also signs you out. Revocation clears unused codes and closes affected streams. A window that already received content may still display a read-only copy. Remote revocation cannot erase downloaded files.

A remembered device uses a [secure HTTP-only cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie) on the dedicated hostname. The gateway saves a credential hash and device metadata. Up to 32 enrollments persist. After 30 days without a new device connection the credential expires. A session lasts up to 12 hours. The oldest unused enrollment is removed when the list fills. Changing the HTTPS origin retires existing enrollments. Generate a new operator key on a replacement host.

The following commands work without a browser. Use the shell functions from the installation guide and set `operator_key` to the private PEM path. The CLI reads the key from stdin for one challenge, signs the requested operation and returns version 1 JSON on success. A failed command exits nonzero. Only `pair` returns a code. Do not record its output in logs.

| Command | Result |
|---|---|
| `server_compose exec -T code60 /usr/local/bin/code60-gateway health` | Checks process reachability by exit status. |
| `server_access inspect` | Shows instance fingerprint, name, release, origin, readiness and database status. |
| `server_access devices` | Lists opaque IDs, session counts, labels, controller and timestamps in Unix milliseconds. |
| `server_access revoke DEVICE_UUID` | Ends access for one full ID from the list. |
| `server_access revoke --all` | Invalidates all sessions, enrollments and unused proofs and resets the pairing attempt limit. |
| `server_access pair` | Issues a fresh proof for the named instance. |

To recover a lost browser, revoke its ID or all devices, then pair a trusted browser. If the operator key is lost, restrict network access and recover the private key from secure storage, or [restore a verified backup](server-portable.md) under a new key. Never send the operator key to an agent or paste it into the Code60 terminal.

## Verify recovery

Choose **Take control** to move authority to another device. Pending campaign decisions still need a person. A disconnected page blocks changes and fetches current state before enabling actions again. Reload if the backend version changed. If an action has an unknown outcome, check the campaign history, the recorded commit and the Git host before retrying. Restarting a container stops live processes. Review interrupted work and reconnect temporary provider credentials.

Run `npm run test:server` to exercise NGINX and Caddy separately with disposable keys, volumes, a local Git remote and a controlled provider. The workflow interrupts the proxy during a streamed turn, checks the recovered result, and verifies that a revoked browser needs a fresh code. Before release, repeat the headless provider walkthrough on the target network with a real supported provider.
