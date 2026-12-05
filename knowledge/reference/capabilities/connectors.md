---
id: KB-REF-005
title: "Capabilities: MCP Servers, Browser Automation, and GitHub"
domain: reference
kind: reference
status: active
summary: Generated capability specs for backend-owned MCP server management, conversational Playwright browser automation, and the GitHub integration.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - mcp
  - browser
  - github
  - reference
---

# Capabilities: MCP Servers, Browser Automation, and GitHub

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## MCP Servers

- ID: `mcp-servers`
- Status: shipped
- Purpose: Switch between the User and Project configuration tabs. Use Add server to open the guided form or Edit JSON to edit raw mcp.json in a modal with Save and Reset controls. Use each server row's Actions menu to edit, move, manage credentials or OAuth sign-in, enable or disable, test connection, or remove the server. Connections shows project approval and active session disconnect/reconnect controls. The MCP Servers actions menu groups reload, backup restoration, reset, interrupted transaction recovery, cleanup verification and the safe troubleshooting report.
- Access: Integrations → MCP Servers
- Prerequisite: none
- Agent access: human-only
- Confirmation: Review forms and Edit JSON changes before Save or Reset. Confirm removal, moves, backup restoration and reset after scope/inheritance review. Review exact project configuration before approval; confirm stdio tests and reviewed Disconnect/Reconnect effects. Explicitly choose persistent or temporary storage; review issuer, scopes, resource and registration before sign-in; confirm forgetting credentials or sign-out. Review captured revisions and effects before confirming Complete/Roll back; confirm owned cleanup verification. Review the safe report before copying.
- Limits: User configuration is database-independent. Project configuration requires an open project and captured runtime/database identity. Project definitions shadow user IDs, including disabled/unapproved entries. New definitions are disabled. Authentication and observed connection health are separate from configured enablement and project approval. Credential references are resolved only in the backend after explicit entry. No credentials or approvals move. Playwright/Context7 templates are opt-in. Invalid files block guided saves; bounded safe malformed files can be repaired in the Edit JSON modal or reset with private preimages. Pending recovery blocks affected writes. Save preserves exact valid text; formatting is explicit and Reset reloads the latest saved file. Restore requires a reviewed valid unpinned backup and fresh revisions; absent-file backups remove the dedicated file. Reset clears this configuration, or User and this project, preserving other project files, credentials, built-ins and running work. Clearing a project may reveal User definitions; clearing User affects other projects. Enablement and approval changes affect future connections. Existing connections retain their captured revisions until explicit Disconnect or idle Reconnect. Reconnect replaces all connectors in the owning ACP session and requires provider load/resume support; otherwise start a new session. Tests initialize/discover only, require project approval, and confirm stdio command launch. Unavailable connectors warn while other tools remain usable. Credentials use macOS Keychain, Linux Secret Service or Windows Credential Manager through a bounded helper. Locked/unavailable storage never falls back silently. Explicit temporary storage lasts until backend restart or sign-out. Security-relevant definition changes require new credential review; label/enablement changes do not. OAuth requires issuer/scope/registration review, S256 and a page/revision-bound single-use callback. Supply client information or use advertised per-installation registration; no shared Code60 client or hosted authentication is provided. Sign-out revokes affected connections immediately; uncertain removal remains visible. Tool calls are never replayed after authentication failure; uncertain refresh requires reauthorization. Configuration recovery reviews every affected live scope and exact recorded state before Complete/Roll back. Closed/replaced projects, newer edits or corrupt evidence block recovery; no force or lock deletion. Verify cleanup retries only retained revoked resources, without reconnecting. Troubleshooting reports are opt-in counts/fixed codes only, with no definitions, identifiers, paths, endpoints, references or secrets. Definitions and references are excluded from awareness and agent tools.
- Pages: `mcp-servers`
- Settings sections: none
- Tools: none

## Browser automation

- ID: `browser`
- Status: shipped
- Purpose: Use Headless, Visible or Existing Browser by stating a preference in chat.
- Access: Relay, Custom Assistant or project chat → ask for browser automation; code60_browser
- Prerequisite: provider
- Agent access: existing-tools
- Confirmation: Existing Browser uses the extension's connection approval; Code60 does not bypass it or provide an extension token.
- Limits: Default Headless. Each live conversation owns its mode and browser connection; no saved setting. status/set-mode never launch processes. list-tools/call lazily run pinned Playwright MCP through Node.js/npm; Chrome must be installed. Existing Browser requires the Playwright Chrome extension and connection approval. Switching modes closes the old connection and loses isolated state; errors never fall back. Calls are serialized, bounded to 100 seconds, and cancellation/Stop/Undo/provider replacement/shutdown close owned processes. External website changes are not undone by message Undo. Browser tools are unavailable to workers, setup probes, helpers and the scheduler. User-configured MCP servers stay independent. Only product-allowed browser tools; no host-code, install, upload or WebMCP tools. Private npm context; 32 MiB temporary automatic artifacts, explicit outputs directly in the owning conversation workspace. Only dispatched turns have browser authority. No native desktop control.
- Pages: none
- Settings sections: none
- Tools: `code60_browser`

## GitHub

- ID: `github`
- Status: shipped
- Purpose: Connect Code60 to GitHub with a personal access token, then read the open pull requests, open issues and CI check summaries of one open project's github.com repository at a time, and comment on, merge or close them and rerun failed checks.
- Access: Integrations → GitHub → Personal access token → Connect; Repository (when several repositories are open); a row's actions menu → Comment, Merge, Rerun Failed Checks or Close; Actions → Replace Token; Actions → Disconnect; or set CODE60_GITHUB_TOKEN in the backend environment; project chat → code60_github_pull_requests, code60_github_issues, code60_github_checks, code60_github_comment, code60_github_merge, code60_github_set_state, code60_github_rerun_failed
- Prerequisite: none
- Agent access: existing-tools
- Confirmation: Connecting and disconnecting are human-only; Disconnect asks for confirmation. Merge and Close ask in the page. An agent change asks in the chat unless GitHub auto-approval is on.
- Limits: Database- and provider-independent. Changes from the page: comment; merge (merge, squash or rebase) only at the head commit shown; close; rerun the failed GitHub Actions runs of the head commit. Each is sent once; an unanswered change is reported as unknown and the list is read again. Project chat agents can make the same changes; Code60 asks in the chat before each one unless GitHub auto-approval is on in Settings → Auto-Approve (default off). Code60 cannot push, create, review, label or read check logs. Supports github.com only; each repository is an open project's origin remote, read locally. The page shows one repository at a time, starting with the selected project's; projects that share a repository are one entry. While showing and not paused, the page reads again about every minute and when the tab becomes visible, quietly and in one GitHub request; reads of the same repository are shared for 15 seconds; a failed background read leaves what is on screen, and Refresh reads at once. The browser names a project only by an opaque identifier, never a path. Agent tools are offered only in project chats, never Relay or workers, and use their own chat's project. The token is verified with GitHub before it is stored, is stored write-only in the OS keychain (or, with explicit consent when no keychain is usable, in backend memory until restart), is sent only to api.github.com, and never reaches agents, providers, terminals or MCP connectors. An operator can instead supply the token as CODE60_GITHUB_TOKEN in the backend environment (for containers): the backend takes it out of its environment at startup, holds it only in memory and prefers it over a stored token; the page shows it read-only; change it there and restart the backend. A fine-grained token needs read access to Metadata, Pull requests, Issues, Checks and Commit statuses of the repository, and to change them write access to Pull requests, Issues, Contents (merge) and Actions (rerun); a classic token needs the repo scope for private repositories. The page shows the token type and expiry and warns a week ahead. One read returns at most 30 open pull requests and 30 open issues, newest first; each pull request's check summary counts check runs and commit statuses. When GitHub rate-limits the token, Code60 sends nothing with it until the reset time (at most an hour); unchanged agent tool reads use GitHub's 304 Not Modified, which does not count. Agent tools return at most 8000 characters of a body and 100 check runs, and mark GitHub text as untrusted. No OAuth sign-in, GitHub Enterprise Server, multiple accounts, webhooks or background polling.
- Pages: `github`
- Settings sections: none
- Tools: `code60_github_pull_requests`, `code60_github_issues`, `code60_github_checks`, `code60_github_comment`, `code60_github_merge`, `code60_github_set_state`, `code60_github_rerun_failed`
