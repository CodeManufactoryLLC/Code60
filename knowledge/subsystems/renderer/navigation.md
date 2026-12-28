---
id: KB-SUB-010
title: Destinations and Navigation History
domain: subsystems
kind: subsystem
status: active
summary: How the Activity Bar selects a sidebar view, projects and pages open, and history restores a destination without starting work.
updated: 2026-12-28
code_refs:
  - src/renderer/navigation.ts
  - src/renderer/primary-sidebar-views.tsx
  - src/renderer/page-tabs.tsx
  - src/renderer/projects-view.tsx
  - src/renderer/navigation-history.ts
  - src/renderer/history-navigation.ts
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - navigation
---

# Destinations and Navigation History

## Destination ownership

Derive static navigation metadata from `navigation.ts` and keep page rendering exhaustive. Dynamic
conversation identities are not static pages. Restore only validated destinations after pairing
and provider verification. Scope storage to the active database or the database-independent
workspace. Preserve navigation handlers, availability checks and view ownership. Navigation alone
never changes execution ownership or silently selects a conversation.

`primaryItems` orders Projects then Chats for the palette. View all in Alerts opens Inbox. Home is
the start page only before connecting a database and has no sidebar row. Keep the splash wordmark
off the sidebar. In Home, show title-only entries in order for Relay, Custom Assistants, Search,
Projects and Sessions. Use the shared Carbon icons, theme, accent, focus and responsive layout.
Relay selects the application conversation once and clears worker selection. Keep database gates
for Search, Projects and Sessions. Custom Assistants opens management without a database, opening
a chat or connecting an agent. Show errors inline.

## Primary Sidebar

Register views in `primary-sidebar-views.tsx` with a component and Activity Bar button.
`app-sidebar.tsx` and `primary-sidebar.tsx` retain each visited view with its scroll, disclosures
and query. Open by default, toggle only from the header panel button and overlay the page below
42rem. See [sidebar sizing and rows](sidebar.md).

- Chats publishes Chat History and Campaigns as separate sections. Keep Relay and project-bound
  conversations, excluding database-wide legacy chats. Custom Assistants lives in history and the
  retired Assistants ID opens it in Chats.
- Projects, Search, Relay and Settings use `leavesTab`. Choosing their icons leaves the current
  tab alone. Chat History is the fallback. Campaigns, Projects and Search require a database.
- A `projects-view.tsx` row opens `page:projects:<stored ID>` via `useProjectPage` with Pull
  requests, Issues and Chats inside it. Keep the picker off the project page. Commands, alerts and
  saved project destinations also show Projects.
- Search and `rag` focus the sidebar field via `sidebarViewOfPage` and `besideSidebar`. Open
  results and citations in tabs, keeping Search visible when opening chats.
- Settings is the sole `hubPages` hub. Its sidebar lists sections and former System pages
  alphanumerically. Mark the entry and Settings icon for listed destinations. Resolve `system` to
  Settings beside the list. No duplicate list on the page. Commands, alerts, Search, status marks
  and retired IDs reveal Settings when opening its pages. Tab strip choices preserve the current
  view via `keepViewFor` and `pageRequests`.

## Project selection

Without a database offer Open database… and New database… directly through the host chooser. Keep
warnings and Relay access. Render the single `project-selector-dialog.tsx` in `AppDialogs`. Use
`useSelectProject()` (from the kit for plugins) or `ProjectPicker`, always triggered by
`SelectProjectButton`. Only its New Project action opens the host folder tree for a project. Pass
`onChoose` to take a stored ID in place, otherwise open the project in Chats. All projects filters
stay menus.

Keep Open project, Forget project and Forget all projects in the palette. Show project and
database action errors and successful project opening as toasts. Allow selection and opening while
other projects are active.

## Creation cards

Projects and individual project homes use a first-position creation card, labelled New Project or
New Session with a decorative Carbon plus, instead of a page-header plus button. Match normal card
width/corners, use a 1px dashed border without gradient artwork or a corner arrow, and center the
label. Keep these cards present for empty lists, keyboard-native and disabled while navigation is
pending. New Project opens the Project Selector. New Session captures its rendered project ID.
Preserve sidebar add controls, retained view state, errors, database gates and main-process
ownership.

## History

Keep labelled Back and Forward icon buttons in the header with disabled states, focus handoff and
visible keyboard focus. Keep their positions when disabled, showing neutral empty circles. Enabled
directions use click-only icons. History never starts work.

Use `navigation-history.ts` and `history-navigation.ts`. Observe state to record page, Settings
page or orchestrator, Relay and worker conversation IDs. Wrap main-process orchestrator selection
in `expect` with its intermediate destinations. Record any other navigation immediately. Update
the arrival entry in place. Restore through existing selection paths with `pageAvailable`. Skip
unavailable chats and slow restores superseded by newer navigation. Keep history in memory only.
