---
id: KB-OPS-029
title: Connect from outside your network
domain: operations
kind: runbook
status: active
summary: Use a temporary Desktop link, open a hosted Server, or set up your own dedicated Linux VPS.
updated: 2026-12-30
code_refs:
  - src/renderer/web-server.tsx
  - src/renderer/aws-launch.ts
  - src/gateway/internet-access.ts
  - src/renderer/internet-stream.ts
  - src/renderer/public/desktop-link.js
  - scripts/stage-tunnel.mjs
  - scripts/test-desktop-link.mjs
  - docker/server/vps/install.sh
  - docker/server/vps/code60-server
  - docker/server/vps/edge.yaml
  - docker/server/vps/Caddyfile
  - test/server-vps.sh
related:
  - KB-OPS-014
  - KB-OPS-025
  - KB-OPS-026
tags:
  - server
  - deployment
  - desktop
---

# Connect from outside your network

| Where should the work run? | Choose |
| --- | --- |
| On this computer while you are away | Temporary Desktop link |
| On an existing remote installation | Connect to a server |
| On an always-on machine you administer | Linux VPS or [AWS](server-aws.md) |

## Temporary Desktop link

Use a build with the bundled helper. From source, run `npm run shell` in a prepared checkout. Start at **Settings → Remote Access (Beta) → Internet access** on the controlling desktop. Before provider setup, close the agent setup dialog and choose Remote Access on the start screen.

1. Enter your own email. By default, the first browser that verifies your email can pair without Desktop approval. To require approval or a key for every browser, clear **Let the first browser pair with just the email PIN**.
2. Choose **Start secure link**. Allow up to 15 minutes for Code60 to check the address and email challenge. Keep your computer awake, online and running Code60. You can leave local network access off.
3. Scan the QR code or open the link in a browser that accepts cookies. Enter the Cloudflare PIN in the same tab. Tap **Take control**. Keep the tab open. If Code60 asks you to **Request access**, compare the numbers and choose **Allow** on Desktop within one minute. Deny any unexpected request.
4. To disconnect, take control back locally, return to Internet access and choose **Stop internet access**. Quitting the owning backend also ends the link. Closing a Desktop window can leave Code60 running in the tray.

Code60 turns email pairing on for each new link. Only one browser can use it, even if multiple devices open the link together. A new tab after that needs approval or a one-time key. The address and QR code contain no key. Stop the link if the wrong browser pairs.

**Away from Desktop?** Before leaving, choose **Copy link** and **Generate access key**. Store the key separately in a password manager. After the PIN, choose **Use an access key instead** and paste the key within five minutes. Choose **Connect to Code60**, then **Take control**. A new key cancels the previous unused key.

You can also choose **Show key QR** on Desktop and **Scan access key** in the phone’s key form. Keep the key QR private. Code60 hides it after one minute. You can show it again while the key remains valid. The phone reads the QR locally and stops the camera after a scan, cancellation or timeout.

This gives full access to your files, tools, approvals and terminal. Use a trusted device. Cloudflare terminates HTTPS and handles the email challenge. Its [Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) are for temporary testing. The service can interrupt a connection. Networks blocking tunnel traffic, email verification or secure WebSockets can prevent access. There is no unauthenticated fallback. Links end within 12 hours, on helper exit or on backend restart. No link starts automatically. Approved work continues when the link closes.

The open tab sends commands and receives live updates on the same verified connection. Reloading or reconnecting starts a new connection and can require another email PIN. If sign-in expires, reload the same tab and verify your email again. The cloud sign-in can expire before the link does. If an embedded browser keeps returning to sign-in, open the original address in Chrome or another supported browser. Use the root address, never a direct API path. If Code60 asks for another key, use the controlling desktop. If the helper exits, create a new link. Check current campaign state before repeating any action that lost its response.

## Run Code60 on AWS

In Desktop, open **Settings → Remote Access (Beta) → Run Code60 on AWS**. Choose a size and review the monthly estimate. **Deploy on AWS** opens CloudFormation in your browser. Code60 sends the release template URL, stack name and sizing defaults. Enter your domain, email and network details in AWS only.

Open **AWS setup and first sign-in** for instructions. In template v2, leave **ClientCidr** blank to sign in from anywhere. The v1 form requires a trusted network. Review AWS permissions and costs before you choose **Create stack**. See the [AWS guide](server-aws.md) for prerequisites, backups and cleanup. After creation, copy **Outputs → ServerUrl** into **Server address**.

## Connect to a server

Under **Connect to a server**, enter the exact HTTPS origin without a path, credentials or query. Choose **Connect** to open the installation in your browser. The server keeps its own projects and credentials. A Desktop link reaches the original computer's projects directly.

For AWS, follow the [launch guide](server-aws.md). After signing into the Server URL, open the EC2 instance named by the stack output in **EC2 → Connect → Session Manager**. Run `sudo /usr/local/sbin/code60-server pair` inside that EC2 terminal. Enter the code on the Server page within 60 seconds.

## Dedicated Linux VPS

Use a fresh x86-64 systemd host with a public IPv4 address, a dedicated DNS A record, and inbound TCP 80 and 443 allowed in your provider firewall. Restrict SSH to your own addresses. Docker publishing can bypass host firewall rules. Avoid hosts with other services, infrastructure credentials or access to trusted networks. Use Ubuntu 24.04 with the distribution Docker packages available for automatic installation. On other systems, install Docker Engine, Compose 2.24.4 or newer, OpenSSL 3, curl and flock first.

From a trusted release checkout **on the VPS**, run the installer and confirm the hostname and public ports.

```sh
sudo bash docker/server/vps/install.sh
```

The default builds the Server image from this checkout. To use a published image, append its verified `repository@sha256:...` reference. Building time depends on the host. The installer provisions three persistent volumes, an operator key, a recovery key and Caddy automatic TLS. It checks for an HTTPS authentication challenge. Caddy renews certificates. Keep both public ports reachable.

1. Save the displayed owner password privately. To see it again, run `sudo code60-server login` in your SSH terminal.
2. Visit the HTTPS address and sign in as `owner`. Run `sudo code60-server pair` on the VPS and enter the returned code within 60 seconds. Check **Remember this browser** only on a private device.
3. Follow [first project setup](server.md). Check `sudo code60-server status` and use `sudo code60-server devices` or `sudo code60-server revoke --all` for access recovery.

### Operations and recovery

- Store protected copies of `/etc/code60-vps/operator.pem` and `recovery.key` away from the machine. Copy encrypted files from `/etc/code60-vps/backups` to separate storage. A local backup alone cannot recover from host loss.
- `sudo code60-server backup` runs a verified encrypted backup. The systemd timer runs daily at 03:00 host time and retains seven copies. Expect a brief maintenance pause and disconnected sessions. Inspect failures with `sudo journalctl -u code60-backup`. Do not resume a writer until its state and any pending move are understood.
- If setup fails, preserve the directory and volumes. Check DNS, disk capacity, Docker, the provider firewall and public ports. Use `sudo code60-server start` only after successful initialization. Check `systemctl status code60-backup.timer`. A partial install may need operator repair. Never delete volumes to force a retry.
- Releases stay pinned. Use [portable recovery and upgrade](server-portable.md) with the verified backup, a fresh installation identity and explicit handover. The wizard does not perform unattended application upgrades.

## Release checks

Run `npm run test:desktop:link` and `npm run test:server:vps`. The browser test uses a local HTTPS edge and a substitute tunnel registration. It checks sign-in redirects, pairing when the edge stops accepting new connections, and recovery in the same tab after a live disconnect. The Compose test uses loopback and a private test CA. Before distribution, verify the real email challenge and live updates from a separate network, then rehearse installation, renewal, reboot and scheduled recovery on a disposable public VPS.
