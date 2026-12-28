---
id: KB-OPS-020
title: First Provider and Project
domain: operations
kind: runbook
status: active
summary: Connect and manage coding-agent providers, find your way around the interface, manage workspace roots, open a project with the chooser, and apply or undo a chat's changes.
updated: 2026-12-22
code_refs:
  - src/renderer/providers-page.tsx
  - src/application/provider-setup-policy.ts
  - src/renderer/host-picker.tsx
  - src/gateway/settings.ts
related:
  - KB-OPS-019
  - KB-REF-019
  - KB-REF-010
tags:
  - getting-started
  - providers
  - workspaces
---

# First Provider and Project

Start with [Install, Open, and Update Code60](install-and-open.md) (`KB-OPS-019`). Per-provider sign-in steps and credential boundaries are in [FAQ: Provider Authentication](../../reference/faq/provider-authentication.md) (`KB-REF-019`).

## 1. Connect a provider

Complete provider verification in the browser. Provider CLIs keep their own authentication; Code60 never asks for their passwords.

- **Code60 Agent** is built in and is the default provider: select it, choose **Enter OpenRouter API key**, paste a key from openrouter.ai/keys and select **Save key**. Code60 keeps the key in your system keychain and passes it only to Code60 Agent.
- **Codex:** select **Codex** to connect an existing authenticated installation, or choose **Install Codex and sign in** and finish the device-code login.
- The same dialog installs and signs in to **Antigravity, Claude, Copilot, Droid, Kiro and OpenCode**. Some return an authorization code to paste into Code60; others show a device code to enter on their website.

If Copilot cannot use a system keychain, Code60 asks before allowing its private-file credential fallback.

Keep setup open until verification and saving finish. **Connected** confirms both succeeded. Closing or cancelling setup, reloading, taking control in another tab or stopping the backend cancels the setup's own installation or login process; it does not log out an account or remove issued credentials. **Retry** requests a new attempt.

## 2. How installation is kept safe

- Installations use fixed, integrity-verified releases in private versioned backend-user storage, preserving existing CLIs and configuration.
- Native archives and platform packages run without vendor install scripts; npm-based installs (the Claude ACP adapter and Codex) disable lifecycle scripts.
- Provider logins stay in each harness's own backend-user storage and survive normal dev-container recreation.
- Custom launch commands, enterprise endpoint forms and API-key entry for providers other than Code60 Agent keep external setup. See [COMPATIBILITY.md](../../../COMPATIBILITY.md) for pinned releases.

## 3. Manage providers

Manage verified providers under **Settings → Providers**.

- The primary provider shows **(Primary)** beside its name. Use a provider's **More actions** menu to change the primary provider or disconnect it.
- Disconnecting your only provider returns Code60 to setup, and **Add Provider** reconnects it with your saved key.
- Saved model defaults can be cleared in the same list.

## 4. Find your way around

After verification Code60 returns to your last available destination for that database and browser; if it is gone, Code60 opens Relay.

- **Workspace** in the header selects the database and theme.
- The sidebar has three rows: **Projects** (each project's pull requests, issues and chats), **Chats** (Relay, project chats, campaigns and Custom Assistants) and **System**. **Search** (the magnifying glass), **Settings** (the gear) and the Alerts bell are at the top right; **View all** in Alerts opens the **Inbox**. System and Settings list their pages, such as Schedules, Usage, GitHub, MCP Servers and Providers. Before a database is connected, Code60 starts on **Home**.

## 5. Workspace roots

Chooser roots default to your home directory. Manage them from a local terminal without stopping active runs:

```sh
code60 roots list
code60 roots add /absolute/workspace/root --yes
code60 roots remove /absolute/workspace/root --yes
```

This writes a private `0600` `gateway/settings.json` atomically and hot-reloads a running gateway. If one root is temporarily unmounted or missing, healthy roots stay browsable. Use only directories you intend Code60 to access. The chooser lists the backend computer's files; it is not an upload dialog.

## 6. Open a project with the chooser

Create or select a database and open a project through the host-side chooser. Project workers require Git with an initial commit; Relay can explicitly target a direct folder.

- Single-root setups open directly into the root folder and remember the last opened project's parent folder.
- Click a row to select or deselect it. Double-click, press Enter or tap the row chevron to browse into a folder.
- Use **Filter folders**, **Show hidden folders** or **Load more** for large directories. **New folder** creates a directory in the current location.
- Check **Will choose** plus the Git isolation, non-sandbox and auto-approve summary before choosing. **Manage roots** shows configured roots read-only with their CLI commands.
- Code60 internal state and `.git` directories are blocked; sensitive system or credential folders need explicit confirmation.
- To create a database, browse to its destination (starting in the default Code60 databases folder) and enter the filename.

## 7. Review or undo a chat's changes

Ask for the change in a chat, then inspect what its workers changed. Code60 merges each finished worker turn straight into the project folder, and chats running at the same time take turns so neither overwrites the other.

- Select the changes tag above the message box (for example `3 files +40 −12`) to open the **Changes** tab.
- Use message **Undo** to restore covered files and return the request unsent. Undo does not reverse external website effects.
- In the chat File Explorer, click a row to select it, use the chevron or Left and Right to collapse or expand folders, and press Enter on a file to open its read-only preview tab. In a project chat, double-click a file to open it in its default app, or right-click a row for Open and Open with. An HTML file's preview tab shows it as a page, and Source shows its text. Relay and Custom Assistant chats have no row menu, and a double-click there opens the preview tab.
