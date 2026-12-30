---
id: KB-SUB-024
title: Main Tab Area and Chat Sidecar
domain: subsystems
kind: subsystem
status: active
summary: Window tabs, previews, campaign documents, per-chat panels, keyboard and drag reordering, and the resizable Sidecar.
updated: 2026-12-28
code_refs:
  - src/renderer/chat-tab-strip.tsx
  - src/renderer/chat-sidecar.tsx
  - src/renderer/page-tab-strip.tsx
  - src/renderer/file-tabs.ts
  - src/renderer/tab-drag.ts
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - tabs-and-sidecar
---

# Main Tab Area and Chat Sidecar

## Main Tab Area

`ChatTabStrip` presents tabs from `chat-tabs.ts`. `work-area-tabs.ts` decides what each choice
does. Keep descriptors stable across unrelated streamed updates. `PanelShell` owns the view area
and focus. `FilePanel` retains file identities, reads and preview state.

The 2.5rem Main Tab Area strip (`chat-tab-strip.tsx`) starts with open chat and page tabs. Follow
them with a divider, any campaign documents for the shown chat, the New tab when open and the New
tab button. Over Chats the chat workspace draws it in the Chat work area beside the Sidecar. Over
a page or the default page `page-tab-strip.tsx` draws the same tabs across the workspace. Page
destinations from Settings, the palette, alerts and history open tabs. Keep pages mounted with
their state. Activity Bar view choices follow [sidebar
navigation](../navigation.md#primary-sidebar). The Chat work area has no panel toggle. Its first
row is the strip. Its second row is the shown chat's header (`.chat-view-header`), including any
Work Owner heading with Catch Me Up or assistant heading with Actions. It has no view switcher and the Chat Sidecar beside the
area holds the chat's other views. Keep tab and panel controls out of page titles.

## Preview and kept tabs

A plain choice in history, a campaign chat row or a page entry reuses the single italic preview
tab. Search links use the same rules via `data-page-tab-choice` or `data-chat-tab-choice`.
Double-click the entry or tab to keep it. Ctrl-click, Command-click or middle-click opens a new
kept tab beside the current tab without replacing a different preview. Focus an existing tab
without duplicating it. Each Settings section has its own tab. Use semibold labels for kept tabs
and their history and campaign agent rows. Selection alone never changes the label weight.

Give every tab a Close button, including the last. With no tabs, hide the Sidecar and show
Code60 and the version on `main-default-page.tsx` without a tab. Closing
a chat's tab never stops or archives it. Tabs live in memory only. A campaign document or the New
tab fills the work area under the strip in the chat's place (`data-document-view`). The chat stays
mounted and inert with tabs, drafts, scroll and preview state intact. Selecting its tab or a chat
in history leaves the document. While displayed, mark the owning chat tab. New tab opens or shows
the window's one `chat-blank-tab.tsx`. List only chats without a tab, with no eager reads. Each
choice opens a kept tab.

## Focus and reordering

Arrows and Home/End move focus. Delete closes the focused tab. Support dragging and Alt+Left/Right
within each group (chats and pages, or documents). Prevent browser navigation and announce the new
position. Fade the trailing edge of clipped tab labels and keep full titles in tooltips. Remeasure
when the title, width or kept state changes. Preserve filename case independently of Button Text
case. Paint each selected or hovered background beneath its label and Close action. Keep the
controls transparent with separate hit targets even when the label extends into the hidden Close
button’s space. Use a named view region such as `Files: main.ts` or `Changes` instead of a
tabpanel per tab. Preserve IDs, cached previews, reader and conversation ownership.

## Chat Sidecar

A chat's File Explorer, Changes, Memory Recall and Terminal are tabs of the Chat Sidecar
(`chat-sidecar.tsx`), a resizable pane at the right of the conversation. There is no view switcher
and the conversation always stays in place. Every chat tied to a project or to Relay (Relay, Work
Owners, assistants, workers) has a Sidecar. Chats without either have none (`chatViewsHost`). The
panel icon in the app header toggles it, open by default, and it hides when no chat is shown. Its
own tab strip (`role="tablist"`, Sidecar tabs) holds at most one File Explorer, Workspace
(campaign Work Owners and assistants only), Changes and Memory Recall, any number of Terminal
tabs, and the files and revisions opened from them (`file-tabs.ts`). With no tab open it shows the
New Tab page of those choices (`SidecarNewTabPage` and `sidecarChoicesFor`). Campaign Home also
lives here for eligible chats. The + menu focuses an already open single-instance tab. Delete
closes the focused tab. Drag or use Alt+Left/Right to reorder. Closing the last tab closes the
Sidecar.

The sash between the conversation and the Sidecar drags, resets on double-click or Enter, and
takes ArrowLeft, ArrowRight, Home and End (`useSidecarSash`). Each chat keeps its own Sidecar tabs
in memory while the app runs, in its session panel or Relay's own panel. A Terminal tab opens the
chat's terminal and stays mounted while hidden. Without a target it says why.
