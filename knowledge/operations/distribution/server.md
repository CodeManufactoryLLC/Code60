---
id: KB-OPS-023
title: Code60 Server installation
domain: operations
kind: runbook
status: active
summary: Build a pinned Server, configure the operator key, pair a browser and run a headless campaign.
updated: 2026-12-29
code_refs:
  - docker/server/compose.yaml
  - docker/server/Dockerfile
  - docker/server/nginx.conf
  - src/gateway/container.ts
  - test/server-private.e2e.ts
related:
  - KB-OPS-012
  - KB-ARCH-006
  - KB-SUB-005
  - KB-OPS-024
  - KB-OPS-025
  - KB-OPS-026
tags:
  - deployment
  - docker
  - server
---

# Code60 Server installation

Run one owner's campaigns on an always-on Linux x86-64 machine. Only the HTTPS proxy publishes a port. The application, agents, repositories, terminal and tools run on that machine. **Anyone who pairs can control the whole installation.** Use a dedicated host or VM, a private network and trusted devices. Keep the Docker socket, cloud credentials, unrelated volumes and administration interfaces away from workloads.

The default NGINX profile is for private access only. For a remote deployment read the [authenticated Caddy guide](server-remote.md) **before starting** and use its Compose function throughout. Keep the firewall closed to the internet, including on cloud machines with a public address mapped to their private IP. Allow only trusted clients to reach the HTTPS port. Never forward port 6060. The ordinary [local Docker setup](docker.md) and [LAN beta](../getting-started/remote-access.md) are separate.

For the managed AWS infrastructure option, see [Launch on EC2](server-aws.md).

## 1. Prepare the host

- Use Docker Engine 28 or newer with Docker Compose 2.24.4 or newer and BuildKit. See [Docker's port publishing guidance](https://docs.docker.com/engine/network/port-publishing/).
- Check out the Server revision. Run these commands from its repository root. Server builds its gateway and browser together over a digest-pinned Linux release. The initial build needs access to Docker Hub and the npm registry. An installed Server needs no Code60 account or Code60 service.
- Choose a private hostname such as `code60.office.example` and point it at the machine's private IPv4 address, for example `192.168.1.40`. Obtain a matching certificate chain and private key in PEM format from your operator. Install the issuing CA on each device. Never bypass browser certificate warnings.
- Copy [the example](../../../docker/server/.env.example) to `docker/server/.env`. Set `CODE60_TLS_CERT` and `CODE60_TLS_KEY` to absolute paths outside the checkout and project volumes. Restrict the key to its owner. Only the proxy mounts it. Use a dedicated hostname with no unrelated services on any port.
- Set `CODE60_SERVER_IP=192.168.1.40`, `CODE60_HOST_PORT=8443` and `CODE60_ORIGIN=https://code60.office.example:8443` using your values. Use lowercase, with no path or trailing slash. For port 443 omit the port from the URL. The default IP is loopback for a host-only test with a private name resolving to 127.0.0.1. Server refuses localhost names, loopback origins and wildcard binds.

## 2. Start and pair

Use a clean shell. Shell variables override the file, including any exported `OPENROUTER_API_KEY`. The commands below use a fixed Compose project name. For a second installation choose a different project name, matching volume names and a different HTTPS address.

Create a new operator key **once per installation** with OpenSSL 3. Keep it on the operator machine, outside the checkout, Docker volumes and container environment. Use a private backup. The public key identifies this installation. Changing the key on existing volumes fails the ownership check. Use a fresh key on restore. Set `CODE60_SERVER_NAME` to a short name you recognise.

```sh
umask 077
operator_key="$HOME/.code60-server-operator.pem"
test ! -e "$operator_key" &&
  openssl genpkey -algorithm ED25519 -out "$operator_key" &&
  printf 'CODE60_OPERATOR_PUBLIC_KEY=%s\n' "$(openssl pkey -in "$operator_key" -pubout -outform DER | openssl base64 -A)" >> docker/server/.env
```

Build once from your chosen checkout and append the resulting immutable image ID to your new environment file. Compose uses this exact local image on every start. Keep it available on the host.

```sh
docker build --platform linux/amd64 -t code60-server:portable -f docker/server/Dockerfile . &&
  docker image inspect code60-server:portable --format 'CODE60_SERVER_IMAGE={{.Id}}' >> docker/server/.env
```

For a private network use the function below. For Caddy substitute [the remote function](server-remote.md) here.

```sh
server_compose() {
  docker compose --env-file docker/server/.env -p code60-server -f docker/server/compose.yaml --profile server "$@"
}
server_access() {
  server_compose exec -T code60 /usr/local/bin/code60-gateway "$@" < "$operator_key"
}
. docker/server/operations.sh
server_compose config --quiet
server_compose pull https
```

Create these external volumes **once, only for a new installation**. Confirm that the names are unused. Docker reuses existing volumes with the same names. Server keeps its database, logins and campaigns in the first volume and repositories in the second. The third holds the installation identity, maintenance state and receipts. For an existing beta or a move, follow [recovery](server-portable.md) instead of running init.

```sh
docker volume create code60-server-home
docker volume create code60-server-projects
docker volume create code60-server-control
server_storage validate && server_storage init install-1
server_compose up -d --wait --no-build --pull never
server_compose exec code60 /usr/local/bin/code60-gateway health
server_access inspect
server_access pair
```

Open your exact HTTPS address. Enter the 16-character `code` from the JSON response within 60 seconds. It works once. A new code replaces the previous one. Select **Remember this browser on this device** only on trusted devices. Otherwise pair each new tab or after a backend restart. There are ten attempts per minute across the installation. Keep codes out of chat, links and logs. **Take control** transfers control and leaves the previous window read-only. Manage devices in **Workspace → Server access** or use the [operator commands](server-remote.md#manage-access).

## 3. Start a campaign without a desktop

1. On the provider setup screen choose **Code60 Agent**. Enter your own OpenRouter key and approve temporary storage if prompted. This built-in provider requires outbound HTTPS to OpenRouter and uses your account for inference. Without a keychain the typed key lasts until restart. To keep the agent configured across restarts, follow the [Docker key guide](../../../docker/README.md#code60-agent-key) and add the key to an owner-only environment file outside the checkout. Use that file with the other settings in place of `docker/server/.env`. Docker administrators can inspect environment variables. Never put a key in an image, repository or terminal history.
2. Put a repository with an initial commit under `/workspaces`. For example, run `server_compose exec code60 git clone https://github.com/OWNER/REPO.git /workspaces/shop` with your repository URL. Configure Git author identity in the container for commits. Private repositories need their own Git access. For campaign delivery use **Settings → GitHub → Sign In with GitHub** and complete the device flow in your browser. GitHub access requires outbound HTTPS.
3. In **New chat → Select Project → New Project** choose the server folder. Open **Campaigns → Create Campaign**, describe the work and set **Agents may go without asking** to **Up to a pull request**. Confirm that the Campaign Manager replies. Review [delivery limits](../../subsystems/campaign-delivery.md) before authorising changes.
4. Close the browser while the agent works. Pair another browser, take control if prompted, open Campaign Home and answer a pending question. A merge beyond the limit needs your confirmation. Protect branches on the Git host too.

## 4. Recreate and recover

Record `CODE60_SERVER_IMAGE` and the source revision. Follow the [drain and backup guide](server-portable.md). Run `server_compose down`, then `server_storage resume restart-1` and repeat the `up`, `health` and `pair` commands. Open the same campaign and check the task, transcript and repository. Reconnect temporary credentials. Only one instance may use the volumes. Recreating containers stops processes. External volumes persist but do not replace backups.

- **Startup failure.** Check `server_compose ps -a` and `server_compose logs --tail=50`. Check the origin, address, port, certificate paths and matching key. A missing external volume needs its original mount restored. Never create a blank replacement to fix a missing database. The runtime user needs write access to home and projects and read access to control.
- **Connection refused.** Check private DNS and the firewall. The proxy starts after gateway health succeeds. Check the exact scheme, hostname and port. After certificate rotation recreate the proxy with `server_compose up -d --force-recreate --no-deps https`.
- **Verification.** With the project's Node version, Docker, OpenSSL and Playwright Chromium available, run `npm ci`, `npx playwright install chromium` and `npm run test:server` in a disposable checkout. This uses fresh test volumes and a controlled ACP provider with external routing disabled for the application. Both proxy profiles run. Before release also repeat section 3 with a supported provider and your own test repository.
