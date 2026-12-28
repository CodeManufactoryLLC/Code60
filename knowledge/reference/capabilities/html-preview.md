---
id: KB-REF-027
title: "Capabilities: HTML Preview"
domain: reference
kind: reference
status: active
summary: Generated capability spec for showing an HTML file from the File Explorer or a campaign's Workspace as a page in the Chat Sidecar.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - files
  - html
  - preview
  - reference
---

# Capabilities: HTML Preview

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## HTML preview

- ID: `html-preview`
- Status: shipped
- Purpose: Show an HTML file from a project chat's File Explorer or a campaign's Workspace as a page in its Chat Sidecar tab, with its styles, scripts and images. Preview / Source switches to its text.
- Access: Chat → Chat Sidecar → File Explorer or Workspace → select an .html or .htm file → Enter, or right-click → Preview
- Prerequisite: runtime
- Agent access: human-only
- Confirmation: The page runs in a frame on an origin of its own (<id>.localhost), read-only and without Code60's credentials. It can read files of its tree except links and names that start with a dot, and its scripts can reach the internet.
- Limits: Only on the computer Code60 runs on: over LAN, and in Relay and Custom Assistant chats, the tab shows source. The page loads again when its own file changes; Reload fetches changed styles or scripts. A link to another site does not load in the tab; Open in browser shows the page in the system browser. A preview's address works until the backend stops or 64 newer ones replace it.
- Pages: none
- Settings sections: none
- Tools: none
