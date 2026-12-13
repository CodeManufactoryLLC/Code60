---
id: KB-OPS-020
title: First Provider and Project
domain: operations
kind: runbook
status: active
summary: Connect a first coding-agent provider, find your way around the interface, manage workspace roots, open a project with the chooser, and apply or undo a chat's changes.
updated: 2026-12-13
code_refs:
  - src/renderer/providers-page.tsx
  - src/application/provider-setup-policy.ts
  - src/renderer/host-picker.tsx
  - src/gateway/settings.ts
related:
  - KB-OPS-019
  - KB-OPS-023
  - KB-REF-010
tags:
  - getting-started
  - providers
  - workspaces
---

# First Provider and Project

Start with [Install, Open, and Update Code60](install-and-open.md) (`KB-OPS-019`).

## 1. Connect a provider

Open **Integrations → Providers**, choose a provider and complete its verification in the browser. **Code60 Agent** is built in and is the default provider: it needs only an OpenRouter API key.

Sign-in steps for every catalog provider, credential storage, managing providers and switching them in a chat are in [Agent Providers](agent-providers.md) (`KB-OPS-023`).

## 2. Find your way around

After verification Code60 returns to your last available destination for that database and browser; if it is gone, Code60 opens Relay.

- **Workspace** in the header selects the database and theme.
- The sidebar starts with **Home**, **Search**, **Chat** (Relay and project chats) and **Assistants**, followed by groups such as **Automations** (Scheduled Jobs and Workflows), **Integrations** (GitHub, MCP Servers and Providers), **Knowledge**, **Prompts**, **System** and **Settings**. Home also links to the Apps index.

## 3. Workspace roots

Chooser roots default to your home directory. Manage them from a local terminal without stopping active runs:

```sh
code60 roots list
code60 roots add /absolute/workspace/root --yes
code60 roots remove /absolute/workspace/root --yes
```

This writes a private `0600` `gateway/settings.json` atomically and hot-reloads a running gateway. If one root is temporarily unmounted or missing, healthy roots stay browsable. Use only directories you intend Code60 to access. The chooser lists the backend computer's files; it is not an upload dialog.

## 4. Open a project with the chooser

Create or select a database and open a project through the host-side chooser. Project workers require Git with an initial commit; Relay can explicitly target a direct folder.

- Single-root setups open directly into the root folder and remember the last opened project's parent folder.
- Click a row to select or deselect it. Double-click, press Enter or tap the row chevron to browse into a folder.
- Use **Filter folders**, **Show hidden folders** or **Load more** for large directories. **New folder** creates a directory in the current location.
- Check **Will choose** plus the Git isolation, non-sandbox and auto-approve summary before choosing. **Manage roots** shows configured roots read-only with their CLI commands.
- Code60 internal state and `.git` directories are blocked; sensitive system or credential folders need explicit confirmation.
- To create a database, browse to its destination (starting in the default Code60 databases folder) and enter the filename.

## 5. Review or undo a chat's changes

Accept the displayed plan to dispatch work and inspect the changes. Code60 merges each finished worker turn straight into the project folder, and chats running at the same time take turns so neither overwrites the other.

- Select the changes tag above the message box (for example `3 files +40 −12`) to open the **Changes** tab.
- Use message **Undo** to restore covered files and return the request unsent. Undo does not reverse external website effects.
- In the chat File Explorer, click a row to select it, use the chevron or Left and Right to collapse or expand folders, and double-click or press Enter on a file to open its read-only preview tab.
