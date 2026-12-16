---
id: KB-OPS-021
title: Remote Access (Beta)
domain: operations
kind: runbook
status: active
summary: Turn on private-LAN access, pair another device with a single-use code, transfer control, and understand the trust and network limits of Remote Access (Beta).
updated: 2026-12-15
code_refs:
  - src/gateway/lan-publisher.ts
  - src/gateway/pairing.ts
related:
  - KB-OPS-019
  - KB-REF-009
tags:
  - getting-started
  - remote-access
  - lan
  - pairing
---

# Remote Access (Beta)

Remote Access lets a phone, tablet or second computer on the same private network use Code60. Capability limits are listed under Remote Access in [providers and access](../../reference/capabilities/providers-and-access.md); security boundaries are in [FAQ: Security and Secrets](../../reference/faq/security-and-secrets.md).

## 1. Turn it on

1. Open **Settings → Remote Access (Beta)** from Code60's localhost browser and enable the switch. Before setting up a provider, close provider setup and choose **Remote Access (Beta)** on the start screen instead; no database is required.
2. The page shows the current LAN URL, for example `http://192.168.0.16:47994`, and a single-use six-digit pairing code valid for sixty seconds.
3. Open that URL on the other device and enter the code. Codes appear as `123-456`; enter them with or without the hyphen.

**New code** replaces the previous code. **Take control** explicitly transfers control of the shared app; confirmations waiting in the other window move with it, and that window stays readable until it takes control back.

## 2. Rules and behavior

- Only the controlling localhost browser can enable or disable LAN access or generate codes.
- LAN pairing is required even when localhost pairing is off.
- The enabled preference survives restart; browser sessions and codes do not.
- The address follows the current primary private IPv4 interface and uses the existing application port. Missing networks or occupied ports show Unavailable; no alternate port is chosen.
- Disabling access disconnects LAN views while approved agents and schedules continue.

## 3. Trust and limits

- Use a trusted LAN: HTTP traffic is unencrypted.
- File choosers show files on the computer running Code60.
- There is no public hosting, TLS certificate setup or router or firewall configuration.
- It works with Code60 run from source and with the standalone `npm run devcontainer -- start` launcher.
- Leave the localhost URL available for server administration and recovery.
