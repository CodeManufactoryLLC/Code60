---
id: KB-REF-009
title: "FAQ: Overview, Requirements, and Setup"
domain: reference
kind: reference
status: active
summary: Frequently asked questions on what Code60 is, supported platforms, system and software requirements, Docker, CLI, and app format.
updated: 2026-12-30
code_refs:
  - src/management/cli.ts
  - src/gateway/server.ts
  - src/platform/support.ts
related:
  - KB-REF-010
  - KB-OPS-012
tags:
  - faq
  - setup
  - requirements
---

# FAQ: Overview, Requirements, and Setup

> **Applies to:** Code60 `v1.0.0-alpha.29` · **Last update:** `2026-12-30`
> Open **Settings → About** to check the local Code60 version.

## Overview

### Is Code60 an agent?

No. Code60 is a local orchestration application for coding agents. External Agent Providers supply the underlying models and coding agents.

Code60 connects to those providers through Agent Client Protocol (ACP) and coordinates them using its Two-Layer Architecture. Code60 provides the browser interface, Code60 Gateway, separate Git worktrees, **Campaigns**, reviews, schedules, and Model Context Protocol (MCP) management.

## Requirements and Setup

### Which platforms does Code60 support?

Code60 is distributed as a Linux `x64` Docker image, with unsigned desktop previews for macOS, Windows and Linux attached to each GitHub pre-release. Contributors can also run it from source on **macOS Apple Silicon** (`arm64`), **Linux `x64`** and **Windows 10 or 11**.

- **macOS:** Requires Apple Silicon (`arm64`).
- **Linux:** Requires `x64` with `glibc` and `libgomp1`. Alpine (`musl`) is not supported. Linux `arm64` has an unsigned desktop preview only.
- **Windows:** Windows 10 or 11, as a preview. See [Does Code60 support Windows?](#does-code60-support-windows)
- **Software prerequisites:** The Docker image needs Docker. Running from source requires Node.js 24 (`>=24.22.0 <25`), `npm`, and Git 2.36 or later. Both need at least one **Agent Provider**.
- **Browser access:** Open Code60 on the host, on your private network or through a temporary Desktop link. See [remote setup](../../operations/distribution/remote-setup.md).

### Does Code60 support Windows?

Yes, as a preview. Code60 runs on **Windows 10 and 11** (`x64` and `arm64`), from source or from the unsigned per-user installer attached to each GitHub pre-release. There is no signed installer yet, so Windows warns before running it and the app does not update itself.

See [Code60 on Windows](../../operations/distribution/windows.md) for installing, updating and uninstalling, and for the SmartScreen warning that unsigned builds show.

### What are the system requirements for running Code60?

- **Operating system:** **macOS Apple Silicon** (`arm64`), **Linux `x64`** with `glibc` and `libgomp1`, or **Windows 10 or 11** (preview).
- **Runtime and tools:** Docker for the image, or Node.js 24 (`>=24.22.0 <25`), `npm`, and Git 2.36 or later to run from source. Both need at least one **Agent Provider**.
- **Hardware and power:** Code60 runs local embeddings on the CPU and requires no graphics card. Scheduled jobs run only while Code60 is running, on an awake machine.
- **Browser and optional tools:** A modern desktop browser for the interface. Browser automation (`code60_browser`) also requires Chrome on the host machine, plus Microsoft's Playwright Chrome extension for existing-browser mode.

### What software do I need to run Code60?

- **Core software:** Docker and a modern web browser. To run from source instead of Docker, Node.js 24 (`>=24.22.0 <25`), `npm`, and Git 2.36 or later.
- **Agent Provider:** At least one Agent Provider. A user can connect an existing command-line interface (CLI) or install a private copy for catalog providers from **Settings → Providers**.
- **Optional software:** Chrome on the host machine for `code60_browser` web automation (plus Microsoft's Playwright Chrome extension for existing-browser mode). Docker with Compose v2 also serves optional contributor container workflows.

See [What are the system requirements for running Code60?](#what-are-the-system-requirements-for-running-code60) for operating-system and hardware details.

### Do I need Docker to run Code60?

For now, yes, unless you run it from source. The released form of Code60 is a Linux `x64` Docker image (`mjholliday/code60`) on port `6060`. See the [Docker distribution guide](../../operations/distribution/docker.md) for setup and security options.

The earlier command-line installer was removed. Contributors can run Code60 from a source checkout on macOS Apple Silicon, Linux x64 and Windows without Docker (`npm run dev`).

Desktop apps for macOS, Windows, and Linux, published today as unsigned previews, are planned to replace the Docker image. See [Does Code60 have a native desktop app?](#does-code60-have-a-native-desktop-app)

- **Linux development container:** Contributors run `npm run devcontainer -- start` for the optional [Linux development container](../../../.devcontainer/README.md).

Optional Docker agent workers for stricter filesystem and network boundaries appear on the future roadmap. Code60 runs without them.

### Does Code60 have a CLI?

Yes, for local status and settings only. The `code60` CLI cannot submit prompts or run coding agents.

- **Opening and pairing:** `code60 open` opens the browser interface of a running backend, and `code60 pairing on|off|status` controls local pairing codes.
- **Status and workspace roots:** `code60 status` reports whether a backend is running, and `code60 roots list|add|remove` manages the folders the file selector can browse. There are no install, update, uninstall, or service commands.
- **Usage reports:** `code60 usage` prints local token-usage summaries and turn breakdowns in table, JSON, Markdown, or CSV format without running agents.
- **Heartbeat checks:** `code60 heartbeat status` and `code60 heartbeat run` inspect or trigger **Code60 Gateway's** local maintenance sweeps without running coding agents.

### Does Code60 have a native desktop app?

Yes, as unsigned previews. Code60 runs Code60 Gateway (a local Node.js 24 backend) with a React browser interface, and the Electron desktop app wraps both.

Each GitHub pre-release attaches the app for macOS Apple Silicon, Windows (`x64` and `arm64`) and Linux (`x64` and `arm64` AppImage).

- **Unsigned:** The operating system warns before opening a package.
- **Updates:** The app does not update itself yet. To update, install a newer package over the old one. Your data is kept.
- **Background work:** Closing or refreshing the browser keeps active agents, **Campaigns**, and **Scheduled Jobs** running in the background.
- **Notifications:** While the window is in the background or not open, the app shows system notifications for items that need a person. It also shows a Dock badge and tray entry. **Settings → Notifications** chooses the events and the detail they show.

Desktop apps for macOS, Windows, and Linux are the planned way to install Code60. See [desktop packages](../../operations/distribution/desktop.md).

### Does Code60 have a native mobile app?

No. Code60 has no native iOS or Android app.

A phone or tablet on the same private local network can open Code60's browser interface through **Remote Access (Beta)**. A user turns it on from the controlling localhost browser under **Settings → Remote Access (Beta)** and enters the single-use 60-second code. File choosers still browse files on the host machine running Code60.

### Can I use Code60 away from my local network?

On Desktop, open **Settings → Remote Access (Beta) → Internet access** and choose **Start secure link**. Keep Code60 running and your computer awake. The link lasts up to 12 hours.

By default, the first browser needs only the Cloudflare email PIN to pair. Anyone who pairs can control your files, approvals and terminal. See [remote setup](../../operations/distribution/remote-setup.md) for approval options and steps to end access.

For work on a separate Linux x64 host, see the [Code60 Server preview](../../operations/distribution/server.md). The server keeps its own projects and credentials. Code60 offers no public hosting service.
