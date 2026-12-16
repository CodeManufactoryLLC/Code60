---
id: KB-OPS-021
title: Remote Access (Beta)
domain: operations
kind: runbook
status: active
summary: Turn on private-LAN access, pair another device with a single-use code, manage remembered devices, transfer control, and understand the trust and network limits of Remote Access (Beta).
updated: 2026-12-15
code_refs:
  - src/gateway/lan-publisher.ts
  - src/gateway/lan-devices.ts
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

The device is now remembered at that URL. New tabs on it connect without a code, and so does the same tab after Code60 restarts or after Remote Access is turned off and on again.

## 2. Paired devices

**Settings → Remote Access (Beta)** on the localhost browser lists each paired device by browser and system (for example *Safari on iPhone*), with when it paired and when it was last used.

- **Forget** removes one device and disconnects its open tabs at once. It needs a new code to connect again.
- **Forget all** removes every device. Use it for a lost or shared device you cannot identify.
- A device unused for 30 days is forgotten on its own.
- Code60 starts on the port it used last time, so the URL stays the same across restarts. If another program took that port, or the computer's network address changed, the URL changes and the device pairs again there.

## 3. Rules and behavior

- Only the controlling localhost browser can enable or disable LAN access or generate codes.
- LAN pairing is required even when localhost pairing is off.
- The enabled preference and paired devices survive restart; codes do not, and each tab gets a new session.
- Code60 saves only a hash of each device's credential, in an owner-only file. The device keeps the credential in its browser storage for that URL, never in a link or cookie; anyone who copies that storage can connect, so forget a device you no longer trust.
- Turning localhost pairing on or off (`code60 pairing on|off`) disconnects every tab but keeps paired devices.
- The address follows the current primary private IPv4 interface and uses the existing application port, which Code60 keeps across restarts when it is free. Missing networks or occupied ports show Unavailable; no alternate port is chosen.
- Disabling access disconnects LAN views while approved agents and schedules continue.

## 4. Trust and limits

- Use a trusted LAN: HTTP traffic is unencrypted.
- File choosers show files on the computer running Code60.
- There is no public hosting, TLS certificate setup or router or firewall configuration.
- It works with Code60 run from source and with the standalone `npm run devcontainer -- start` launcher.
- Leave the localhost URL available for server administration and recovery.
