---
id: KB-SUB-017
title: MCP Server Management
domain: subsystems
kind: subsystem
status: active
summary: Human-only configuration, editor drafts, permissions, connection tests, credential ownership, journal recovery and safe diagnostics.
updated: 2026-12-28
code_refs:
  - src/renderer/mcp-workspace.tsx
  - src/renderer/mcp-json-editor.tsx
  - src/renderer/mcp-runtime.tsx
  - src/renderer/mcp-authentication.tsx
  - src/renderer/mcp-recovery.tsx
  - src/renderer/mcp-troubleshooting.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - mcp-settings
---

# MCP Server Management

## Guided management

Use controlled Carbon line tabs in Settings → MCP Servers. Preserve guided edit ownership and
confirm before leaving dirty JSON. Separate configuration recovery from per-server connection and
authentication actions.

Manage dedicated `mcp.json` files through the five narrow human-only guided operations. User scope
needs no database. Project scope requires the captured runtime UUID, epoch and canonical storage
identity. Serialize writes with lifecycle changes and pass stable request IDs and revisions to the
store. Never accept paths or expose management to agents. Explicit management reads may contain
definitions and references. Ordinary snapshots, awareness and diagnostics must never contain them.
Publish payload-free notices only.

Preserve malformed files, pending evidence and failed drafts. New entries are disabled. Edits
preserve enabled state. Review templates and pasted definitions without launching them.

## JSON and reset

Read and save exact text over strict bounded UTF-8 base64. Bind valid unpinned backup preview and
restore to reviewed identity. Confirm single and combined resets. Keep drafts in memory with
captured ownership. Never overwrite dirty JSON from guided forms or stale replies. Repair or reset
safe malformed originals only with private preimages. Reset journals include unchanged inheritance
guards. User publishes before project. Leave missing and empty targets untouched.

Use local Zod-derived Monaco completion, JSON workers and fixed shared-validator markers. No
remote schemas, widened CSP, replay, path capability, resolved credentials or runtime authority.

## Connections

Dedicated `mcp.json` files are authoritative. Never read or migrate `config.json.mcpServers`.
Application reuses its store and owns resolution, private exact-revision approvals and session and
turn authority. Core's optional resource hook creates fresh per-session resources on new, load,
resume, handoff and continuity replacement. Exclude helpers and scheduler. Gateway owns the
private capability broker and injects the agents transport port. Only agents own the pinned MCP
SDK. Platform owns process groups. Give providers fixed stdio adapter descriptors and ephemeral
capabilities, never upstream definitions or credentials. No application-to-agents dependency.

Tools only. Keep ACP permissions independent of turn authority. Revoke before cleanup. Never
replay uncertain calls or automatically resume HTTP transport. Tests only initialize and discover,
with page ownership and stdio launch confirmation. Enable and approval changes affect future
connections. Disconnect and Reconnect are explicit. Reconnect requires idle and provider
load/resume support, previews every affected connector and sends no prompt. Keep JSON drafts and
recovery evidence. Publish safe status and payload-free notices only.

## Credentials and OAuth

Follow the [module boundaries](../../../ARCHITECTURE.md#module-boundaries-src),
[MCP credential and confirmation rules](../../reference/capabilities/connectors.md#mcp-servers)
and [secret storage boundary](../../../src/renderer/AGENTS.md#browser-and-data-boundaries).
Only platform loads the native keyring, in a bounded private-pipe helper. Linux must explicitly
use Secret Service.
Gateway owns callback and private listener lifetimes. Application owns page, revision, issuer,
resource and grant fences and injected transports.

OAuth uses reviewed registration, S256 and single-use five-minute callbacks. Disable SDK
authentication and replay. A grant has one refresh. Uncertain exchanges require explicit
authorization. Revoke before cleanup or deletion. Preserve tombstones and unresolved ownership.
Never reactivate old credential heads. Temporary storage requires explicit consent and lasts only
until backend restart or sign-out.

Credential writes, forget and sign-out are narrow human-only operations with safe metadata. There
is no browser secret-read endpoint. Preserve JSON drafts and recovery evidence. Exclude dedicated
integrations, Code60 registrations and hosted authentication.

## Recovery

Human-only recovery lists and reviews registered targets, exact configuration revisions and a
private journal identity and content revision. Confirm Complete or Roll back through application
lifecycle serialization. Require the captured live runtime and epoch for every affected project.
Block unknown or corrupt evidence, replaced roots and third states. No force, lock deletion,
automatic replay or path input. Keep drafts during recovery and compare or explicitly reload
afterward. Configuration recovery never restores credentials, approvals or session authority.

## Troubleshooting

Only fixed allowlisted failure codes/stages and guidance reach status/report views. Never echo
server exceptions/output. Optional troubleshooting reports contain counts and states only, never
names/IDs, definitions, paths, endpoints, references or secrets. Cleanup verification retries
retained revoked handles for the captured scope only, coalesces concurrent attempts and retains
ownership on failure. It never reconnects, launches a process, retries a business call or
discovers/kills processes by name.
