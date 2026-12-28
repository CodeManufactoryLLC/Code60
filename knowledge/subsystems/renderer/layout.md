---
id: KB-SUB-012
title: Page Layout and Motion
domain: subsystems
kind: subsystem
status: active
summary: Carbon column alignment, page header ownership, action placement, shell geometry, background grid, footer and motion.
updated: 2026-12-28
code_refs:
  - src/renderer/styles/layout.css
  - src/renderer/content-page-header.tsx
  - src/renderer/page-title.tsx
  - src/renderer/sidebar-footer-actions.tsx
related:
  - KB-ARCH-004
  - KB-GOV-003
tags:
  - renderer
  - layout
---

# Page Layout and Motion

## Grid and styles

Each retained destination is a full-span Carbon Column in the product Grid. Let that column own
the outer margins and gutters. Align page titles, tabs, lists, form groups and table edges to its
start. Bound reading widths from that edge. Keep component padding inside toolbars, rows and
fields. Use the shared responsive heading inset and gap, with Carbon spacing tokens between
related controls and larger tokens between sections.

Put rules in their feature sheet under `styles/`. Reconcile existing declarations instead of
appending late fixes. Only the shared layout sheet places outer panels in the workspace grid. Chat
shares the flexible content track. The header owns the sidebar toggle. Keep `data-theme` separate
from resolved `data-color-scheme`, using the latter for dark colors and artwork. Scope Monaco
overrides to its internals. Never restore a universal important radius reset or global rounding
patch.

## Shells and grid background

Use 1px borders on card shells, including navigation, creation, composer, approval, job detail,
Settings groups and Services. Preserve fills, focus, padding and borderless retained wrappers.
Outer content, conversation and sidebar shells are shadowless. Leave nested cards and button
treatments independent. Keep the document area unframed and the right file panel free of top,
bottom and left padding.

Primary content and conversation cards paint a stationary 24px square CSS grid on the opaque
reading surface. Use 1px lines at 7% black in Light and 8% white in Dark. No overlay or input
interception. Navigation, inspectors, nested cards, fields, composers and messages retain their
own fills. Keep the Chat wrapper transparent and omit the grid in forced colors.

`NavigationCards` renders Home destinations as list rows. Keep each Open button and its row
actions as siblings. Preserve saved text choices and chat’s own heading spacing.

The following dimensions apply only to the former `.home-cards` grid. Keep cards 224px wide
with 36px artwork, 32px gaps between wrapping columns and separate heading spacing. Never stretch
one- or two-column rows. For `.home-card-name`, scale the independent Card Titles size by 9/11
with an 8px minimum and an 18px default.

## Workspace header

Keep Back, Forward, the sidebar toggle and global controls in the Carbon product header, without
a current-page combobox or ancestor popup. In the sidecar, `FilesPage` owns the Explorer and
Workspace views’ `.files-header`. It wraps independently of the product header. Keep wrapped
text and focus outlines unclipped. Use Canvas and CanvasText in forced colors. Avoid redundant
writes when measuring and disconnect observers on disposal.

The remaining `.workspace-header` and `.workspace-breadcrumbs` styles have no matching markup.
For the former workspace header card only, align the card with the conversation column and
synchronize its measured height with the Files header. Halve the original horizontal padding,
including control insets. Retain responsive history and appearance controls, theme and forced
colors, a 54px minimum height, 2px vertical padding, 5px corners, a 1px border and no shadow.

## Content headers

Use a stationary, transparent header in each main and detail page. Keep the title the sole page
heading and preserve stored chat, sidebar and rename-dialog identities. Keep it in flow and pinned
while stacked chats scroll. Use `overflow: clip` on conversation cards so the workspace owns
sticky scrolling. Keep a minimum 44px row, symmetric corner clearance, saved title styles,
wrapping and a 24px content gap. Center the group with decorative navigation artwork 8px before
the title, a 12px action gap and 36px trigger target. Use the actual project, provider or chat
name once. Omit the menu when there are no commands. Leave standalone and nested headings alone.

Follow [`UX-1.3.1` through
`UX-1.3.7`](../../governance/ui-ux-standards.md#13-page-header-actions-dropdown) for the labelled
Actions menu, primary action, narrow layouts and destructive confirmations. Include page-level
table commands and chat Rename. Keep table search, filters, columns, settings, scope, paging, add
rows, creation cards, forms, composer and message controls, row menus, service lifecycle and
recovery actions in context. Nested Files views and dialogs keep their layouts. Preserve
capability access paths and availability.

`PageTitle` publishes renderer-only `PageAction` descriptors and its title into the nearest header
slot owned by its card. Ordinary page Cards and conversation Cards own separate slots.
Hidden or inert retained owners cannot publish titles or actions or keep popups. Only the
outgoing chat may retain its title while navigation is pending and the chat is inert.
Preserve inherited disabled Settings fieldsets across portals and close without
focusing hidden owners. Stable action IDs, existing handlers, busy/disabled rules, toggle state,
descriptions, confirmations and owner guards remain intact. Menus retain keyboard/typeahead,
viewport anchoring and focus handoff to editors/dialogs. No global action registry, bridge API,
setting or schema is introduced.

Disconnect observers on disposal. During selection, keep the outgoing chat visible but inert with
detail reads paused until the selected snapshot arrives. Keep its title in place until the
handoff. Keep focus and rename identity intact.

## Motion

Translate only newly selected visible non-chat content over the shared 175ms duration, including
projects and the visible Settings section. Keep the card still and opaque. Skip initial render and
hydration, splash, hidden or inert views, reduced motion and forced colors. Never remount retained
views, delay navigation, reset drafts, scroll or focus, or replay entrances on late identities or
background updates. Cancel on replacement, rapid navigation, resizing, hiding, preference change
and disposal. Follow
[`UX-2.1.5`](../../governance/ui-ux-standards.md#21-transcript-layout-and-scroll-behavior) for
conversations.

For sidebar project and owned-worker groups only, use a 20ms delay then 175ms height and opacity
transition. Keep children mounted and closed groups immediately inert and ARIA-hidden. Reverse
continuously and reveal focused destinations immediately without clipping. Preserve expansion,
external reveals, selection and keyboard navigation. Fade navigation hover fills in and out with
the same timing. Focus is immediate. Skip transitions and delay for reduced motion and forced
colors.

## Footer

Use one opaque full-width footer outside scrolling panels, without a top border. Default to 20px
content height with 4px bottom padding. Center controls vertically. Show the selected
conversation's agent-message age in the left last-seen trigger. Only activation opens the polling
dialog with centered equal-width Pause/Start and Refresh buttons and 200px minimum height bounded
by the viewport. Give last-seen and harness mode triggers 12px horizontal padding. Show updates,
actionable pending approval count and full runtime version at bottom right. Use black in Dark.
Match resting Last Message, return and database glyphs to footer text.

Align the named Carbon database icon with the sidebar's right edge on the Last Message line. Put
the separate Carbon back arrow immediately left, labelled and tipped “return to splash page”. Keep
it available across reloads, open projects and active runs. Return preserves database, projects,
chats, drafts and active work. Start/Escape re-enters. Reuse the database modal and project
selector busy and active-run restrictions.
