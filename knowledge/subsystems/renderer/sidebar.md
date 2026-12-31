---
id: KB-SUB-011
title: Sidebar Rows and Project Actions
domain: subsystems
kind: subsystem
status: active
summary: Shared width, labels, keyboard interaction, project disclosures, worker hierarchy, reply counts and provider artwork.
updated: 2026-12-28
code_refs:
  - src/renderer/app-sidebar.tsx
  - src/renderer/chat-history-width.ts
  - src/renderer/carbon-chat-history.tsx
  - src/renderer/chat-history-panel.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - sidebar
---

# Sidebar Rows and Project Actions

## Width and visibility

Keep the Primary Sidebar borderless and free of full-height divider overlays. Resolve the track at
`.app`, where the live override is set. Header, navigation and footer database action follow
resizing. The borderless right-edge handle has visible focus and supports pointer, Left/Right,
Home/End and double-click reset. Remember one local width across views, default 512px and bounded
to 192–560px with space for content (`chat-history-width.ts`). Resizing is immediate and preserves
drafts, selection and disclosures. Show the splitter line after 300ms of hover and immediately
on drag or keyboard focus.

Remember collapse locally. When closing, make mounted contents inert and hide them from assistive
technology immediately. Collapse the track to zero. Keep the toggle and footer actions reachable.
Never expand on hover. Retain saved width and scroll. Let the list scroll within available height with a
hidden scrollbar and scroll anchoring disabled. Avoid refocusing the active destination and
preserve keyboard and external reveals.

## Row geometry

Left sidebar sections and rows have no outer padding, inter-row margins or accordion-heading gaps,
so selected backgrounds fill to the inner Card border and adjoining rows. Keep label padding
inside each row and preserve text and icon alignment, proportional row heights, section dividers
and accordion semantics.

Navigation rows scale with saved Button Text size, including below the default. Allow 38px of
content at 15px text, scaling proportionally, plus 2px for borders. Default rows are 40px with no
fixed minimum. Every page, project, chat and worker row uses that shared height. Clamp row action
targets and circular glyphs to fit the smallest row without overlap, retaining keyboard controls
and icon proportions. Use square buttons and highlights. Keep section dividers full width and
label insets inside buttons. Start page labels at least 40px in, growing for icons, with 24px
hierarchy steps and a 4px conversation offset. Add 15px inside the shared icon/text inset without
changing the icon gap or moving the selection fill. Keep the 12px workspace inset separate from
row fills. Campaign sections use their own insets. Indent agent content by 0.75rem and nested
subagents by a further 0.5in while retaining the full-width row fill.

Paint each conversation label, Rename and Archive actions and worker disclosure on one square
outer row background with straight internal seams. Keep the buttons independent, their enabled
fills transparent and their focus, context-menu, disabled and keyboard behavior intact. Keep
actions on one line and ellipsize long labels. The Settings and orchestrator actions share their
row highlight. Preserve text color on press, hover fill on mouse down, forced-color selection
outlines and accessible current state. In Chat highlight the current conversation instead of its
parent. Clear that state elsewhere. Never dim unrelated rows during guarded selection.

## Project disclosures

Give the Projects heading a circular Select Project action immediately left of its separate
circular chevron. Keep it available when collapsed, disabled without a database, named, in
keyboard order, with a tooltip and native activation. Open the [Project
Selector](navigation.md#project-selection) with no duplicate selector row. Center it with equal
horizontal padding.

Project labels open home. Neither labels nor row backgrounds toggle expansion. Keep New Session
(+), red × and the dedicated chevron independent in that order. Creation preserves expansion and
has no duplicate row. Keep 2px vertical navigation padding. Remember expansion through navigation
and ancestor hiding. Only the chevron changes project disclosure, apart from revealing an external
destination. Preserve `aria-expanded`, arrow keys and independent focus. Rotate only the chevron
glyph. Follow [sidebar motion](layout.md#motion).

Keep labelled conversations nested under projects. Share in-flight guards and visible errors
between creation and selection. Collapsing never changes the conversation. Preserve drafts,
transcripts, scroll, background counts and accessible descriptions of errors and status. Relay
never reveals project chats.

## Conversation actions

Use main-process orchestrator titles with numbered fallbacks. The label opens the chat and the
main header displays and edits the same name. Use separate named circular Rename and Archive icon
buttons. Show them only on their own row's hover or keyboard focus, reserving space and keeping
hidden actions keyboard reachable. Keep Open, Rename and Archive in the bounded anchored context
menu with right-click, Shift+F10, dismissal and focus restoration. Use a separate labelled Carbon
plus for New chat. Archiving hides only the orchestrator and retains sessions, work and access to
workers.

Use a separate leading toggle for owned workers. Keep the footer database icon separate from
navigation. Keep Carbon chevrons and action icons proportional to navigation text. Decorative SVGs
inherit label and forced colors, stay non-focusable and keep an 8px label gap and at least 12px
leading space. Keep artwork fully opaque even when labels are muted.

## Workers

Show current-project worker sessions, including history, in the normal Chat hierarchy. Nest only
known owned workers beneath their controlling orchestrator. Unknown/manual sessions stay directly
beneath Chat, except finished ones, which are hidden unless a current orchestrator owns them or
the user opened them. Name workers, in rows and their chat heading, by the role label the
orchestrator assigned at dispatch, falling back to provider / short run ID. Keep sidebar names as
text beside their decorative icons, with role and status in accessible descriptions and tooltips,
plus independent approval counts. Show unread reply counts only for orchestrators, never worker
badges, tooltips or accessible descriptions. Separate worker disclosures expand on new children
without changing selection. Otherwise retain manual collapse. External navigation reveals
ancestors. Preserve visible-row keyboard navigation, drafts, scroll, permissions, recovery, Copy,
timing and document tabs. No popup, dock, fullscreen, close/minimize or reorder controls. Worker
selection must not change backend orchestrator selection. Load history on demand through the
shared cache, never merely to populate rows.

Aggregate activity by the current project's worker IDs owned by each conversation. Never infer
activity from the global worker list or process existence. Keep sendability and Stop tied to the
orchestrator alone.

## Counts

Conversation rows show numeric unread and approval counts. Omit visible activity, completion and
error labels. Keep status in accessible descriptions and tooltips. Keep counts in a separate
reserved column. Ellipsize names before they overlap those indicators. Count each turn once at its
first nonempty agent text. Opening Chat marks all present replies read regardless of scroll.
Open-chat streams stay read. Persist only database/run-scoped read markers in session storage,
never message content. Use pushed events without polling or new IPC.

At narrow sidebar widths, simultaneous project chat counts stack within their reserved indicator
column. Preserve label room, both unread/approval badges, leading worker artwork disclosure and
independent Rename/Archive targets without clipping.

## Provider artwork

Use `AgentLogo` with each chat's own run provider, never the global primary. Put the mark on the
leading worker disclosure when present, otherwise in the decorative gutter. Use the terminal
fallback for unknown providers. Bound its size independently of text and activity. Preserve
Light/Dark rendering, labels, selection, disclosure and read ownership.

In Carbon history and its search results, show assigned handle icons for project chats, workers
and Custom Assistants. Otherwise use `agentLogoPartProps` on the item's `name` part for project
chats, Relay and Custom Assistants. Workers never get a provider mark. Keep an empty aligned
gutter when there is no artwork. The campaign header uses the mountain icon. Main Chat shows the
Work Owner's saved origami animal. The Orchestrator shows its own origami shape like other assistants.

Show a spotlight across a queued or working row’s name without another gutter, including for
workers. Omit it when waiting for approval or solely for workers. A collapsed group can show
hidden activity on its heading. Use a steady dotted underline for reduced motion or forced colors.
