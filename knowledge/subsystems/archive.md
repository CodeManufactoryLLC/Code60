---
id: KB-SUB-009
title: Archive
domain: subsystems
kind: subsystem
status: active
summary: How Settings, Archive lists every archived chat, campaign, Custom Assistant and side chat, how restore and restore-both work, and what delete removes and never touches.
updated: 2026-12-28
code_refs:
  - src/bridge/archive.ts
  - src/application/host-archive.ts
  - src/application/archive-chats.ts
  - src/application/archive-workers.ts
  - src/renderer/archive-page.tsx
  - src/renderer/archive-model.ts
  - src/renderer/archive-open.ts
  - src/application/project-search-reader.ts
related:
  - KB-SUB-005
  - KB-SUB-007
  - KB-SUB-008
tags:
  - archive
  - settings
  - interface
---

# Archive

Settings, Archive is the one place that lists, restores and deletes archived items. How an item gets archived is unchanged: a chat's Archive action, a campaign's Archive, an assistant's Archive.

## 1. One list of every kind

- `ARCHIVE_KINDS` (`src/bridge/archive.ts`) names every kind Code60 can archive: chats, campaigns, Custom Assistants and campaign side chats (`side-chat`, labelled Side chat). Assistants and side chats are read by two sources over the one assistants' catalog. `HostArchive` reads each kind through its own `ArchiveSource`; a new kind adds an entry and a source, and the page needs nothing else.
- The list holds archived items of every known project, loaded or not. A chat of a project that is not loaded is read from its saved file, without loading the project.
- Each row names the item, its kind, its project (None for an assistant of no campaign), when it was archived, and the campaign it belongs to.
- Newest archived first. Items archived before archive times were kept come last. Chats keep `archivedAt` (saved chat format 3), assistants keep `archivedAt` (`agents.json` format 4), and campaigns keep `archived_at`.
- The project filter shows that project's items and items of no project. The search keeps names that contain the text, ignoring letter case, with the filter.
- Other lists hide archived items: Chat History has no Archived Assistants group, and the campaign accordions and the campaign list have no Archived group for assistants or campaigns. Search leaves out archived chats and their workers, and refuses to open a result whose chat was archived after the search.

## 2. Restore

- Restore keeps the page open, takes the item off the list and shows a toast that names it, with Open. Open leaves Settings and shows the chat, the campaign's Work Owner or the assistant, loading its project first when needed.
- An item of an archived campaign asks to restore both. Restore both restores the campaign and then the item; Cancel leaves both archived. The backend refuses such a restore unless the request says both. When the item then fails, the campaign is archived again; if that fails too, the error says the campaign was restored.
- Restoring a campaign also opens its Work Owner chat again.
- An item whose project folder is missing stays archived, and its row says the folder is missing.

## 3. Delete

- Delete asks first through the backend's confirmation port ("Delete for good?"), naming the item and saying it cannot be undone, so no request deletes without the person. Cancel changes nothing.
- A chat: its saved record and folder (transcript and run data), and its workers: each worktree, its local `code60/` branch and its run record. A worker belongs to the chat when its record names the chat as owner, or names no owner and the chat saved it.
- A chat's mailbox (`chat:<runId>`) goes too, after its waiting mail is passed on. So do the memories scoped to the chat's own conversations, and the evidence only they cite. Project-scoped and shared memories stay.
- Usage records stay: they are aggregate accounting history.
- An assistant or a side chat: its catalog entry, its current definition (a side chat has none) and its conversation folder, and the workers whose record names it as owner, in every known project.
- A campaign: its own chats and assistants as above, its workspace folder (tasks, specs, notes, inbox) and its rows. Only a folder inside the Campaigns folder is removed, never the project.
- A loaded chat's session is forgotten only once its record is gone from disk; a step that fails is listed and the rest still runs. Restore and delete of a project that is not loaded hold its chat store's writes across their read and write.
- A worker that names no owner counts as a chat's only when no other saved chat lists it.
- Live workers are stopped first. A worker that is running or whose agent may be alive is refused and reported, never forced. One failure does not stop the rest; the page lists what could not be removed.
- Nothing on GitHub changes: no pull request, remote branch or push.
