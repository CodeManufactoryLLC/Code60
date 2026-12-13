---
id: KB-ARCH-008
title: "ADR: Electron Shell Around the Node Backend"
domain: architecture
kind: adr
status: active
summary: Code60 ships as an Electron desktop app whose shell only hosts a window, tray and updater around the unchanged Node gateway and browser SPA.
updated: 2026-12-03
code_refs:
  - src/gateway
  - src/renderer
  - src/bridge/operations.ts
  - src/management
  - test/boundaries.test.ts
related:
  - KB-ARCH-002
  - KB-ARCH-003
  - KB-ARCH-006
  - KB-ARCH-009
  - KB-ARCH-010
  - KB-ARCH-011
tags:
  - adr
  - electron
  - desktop
  - shell
---

# ADR: Electron Shell Around the Node Backend

Status: active, accepted 2026-12-01. Implemented for macOS, Linux and Windows as unsigned packages, attached to GitHub pre-releases as previews ([desktop packages](../../../operations/distribution/desktop.md)); not released as signed builds. Differences from this decision as first written are listed in section 2.7.

## 1. Context and motivation

User testing showed that distributing Code60 as a Docker image leaves too many kinds of project without a low-friction path to local development. Desktop apps for macOS, Windows and Linux are the way forward.

Code60 was an Electron app before. That attempt was removed on 2026-11-23 for two reasons:

- macOS and Windows build and test times became a bottleneck, made worse by flaky results.
- OS-native concerns were not separated from cross-platform code, so real machines failed in ways tests had not predicted.

In that design the application ran inside Electron's main process (`src/desktop`) and the interface reached it over Electron IPC. Every behavior therefore needed Electron, and usually a native runner, to test.

Since then the application has become a Node gateway serving a React SPA over HTTP and SSE, with typed operations in `src/bridge/operations.ts` and 12 statically enforced modules. That separation is what makes a second attempt viable.

## 2. Decision

Electron is a thin shell around the existing backend. It is not the application runtime.

### 2.1 Process layout

- The shell (Electron main process) launches the backend as a child process and supervises it.
- The backend is the same gateway that runs today, bound to `127.0.0.1` on an ephemeral port (`SEC-1.1.1`).
- The shell opens one `BrowserWindow` on the gateway's loopback origin.
- The renderer is unchanged. It keeps using `BrowserClient` over `/api/operation` and the event stream. No application operation travels over Electron IPC.

### 2.2 Backend runtime

The package bundles the pinned Node 24 binary and runs the backend on it, instead of using Electron's embedded Node.

- The backend runs on the Node version that CI tests.
- Electron upgrades do not change the backend runtime.
- Native helpers stay standalone executables, so nothing is tied to Electron's ABI.
- Users no longer need to install Node. Git remains a prerequisite.

### 2.3 What the shell owns

The shell owns desktop concerns only:

- window, application menu, tray icon and single-instance lock
- native folder picker, returning the same opaque IDs as `SEC-1.2.4`
- backend launch, health wait, restart and shutdown
- login item registration, opt-in under `SEC-1.2.7`
- update download and installation (see `KB-ARCH-011`)
- local management actions that the CLI performs today, such as the pairing policy switch (`SEC-1.2.8`)
- system notifications, the Dock badge and tray status for alerts, read from the backend's `attention` management action at the detail the user chose (`SEC-1.6.11`, added 2026-12-05)

The shell holds no project, run, provider or credential logic.

### 2.4 Background behavior

- Closing the window leaves the shell, backend and scheduler running, with a tray icon.
- Quit stops the backend and scheduler together, as `SEC-1.2.9` already requires.
- Starting at login is opt-in. On Linux the platform adapter writes an XDG autostart entry, because Electron's login-item API does not cover Linux.
- Where a desktop has no tray (stock GNOME), the app keeps running in the background and relaunching it brings the window forward.
- The `launchd` and `systemd --user` service registrations are removed. The app is the only supervisor.

### 2.5 Module boundary

A 13th module, `src/shell`, is the only module allowed to import `electron`.

- It depends on `contracts`, and on `platform` for supervising the backend child.
- It reaches the backend through the private management protocol the CLI uses (`SEC-1.2.6`), not through browser pairing.
- `renderer`, `bridge` and `contracts` keep their ban on `node:*` and on `electron`.

### 2.6 Shell hardening

- Sandbox and context isolation on; Node integration off.
- Navigation and new windows are locked to the gateway origin. Other links go through the existing `openWebLink` validation and open in the system browser.
- The preload script is limited to the folder picker and window controls.
- Electron fuses disable `RunAsNode` and `NODE_OPTIONS`, and enable ASAR integrity.
- The existing CSP (`SEC-1.1.7`) and Host/Origin checks (`SEC-1.1.6`) stay in force.

### 2.7 As built

- **No preload script at all.** The folder picker stays the backend's in-page chooser, so the window has no bridge to the shell (`SEC-1.6.2`). A native picker would need one and is deferred.
- **Pairing.** The shell does not pair the window on the user's behalf. With pairing on, the tray shows the code in a native dialog and the user types it into the window (`SEC-1.6.8`).
- **Module rule.** `shell` depends on `platform` only. The management client moved into `platform` so the shell does not load the gateway, and the shell keeps its own copy of the protocol version, pinned to the gateway's by a test.
- **Attach.** If a backend already runs against the same state, the shell attaches to it and never stops it.
- **Cookie encryption fuse is off**, because the interface stores no cookies and the fuse makes macOS ask for keychain access.

## 3. Tradeoffs

### 3.1 Pros

- Nearly all behavior stays testable on Linux in headless Chromium, as today.
- The shell is small and identical across operating systems, so OS-specific failures point at the platform adapter (`KB-ARCH-009`).
- The renderer and the operation contract need no rewrite.
- A plain browser can still open the gateway during development and diagnosis.

### 3.2 Cons

- Each package carries Electron and a Node runtime, adding download size.
- There are two supervised processes instead of one, so startup and shutdown ordering needs care.
- A second security surface (the shell) has to be hardened and reviewed.
- `SECURITY.md` section 1.1 was written for an arbitrary local browser and needs wording for the shell window.

## 4. Verification and code boundaries

- [test/boundaries.test.ts](../../../../test/boundaries.test.ts) allows `electron` imports only in `src/shell` and keeps every other rule.
- `CON-3.1.2` applies: the Structurizr model, `KB-ARCH-002`, `KB-ARCH-003` and `KB-ARCH-006` gain the shell container and lose the Docker and login-service deployments.
- A shell test proves that the window cannot navigate off the gateway origin and that the preload exposes only the allowed functions.
- A lifecycle test proves that Quit stops backend and scheduler, and that closing the window does not.
- The packaged smoke test in `KB-ARCH-010` launches the real package and waits for gateway health on every target.
