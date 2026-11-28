---
id: KB-GOV-003
title: UI and UX Standards
domain: governance
kind: normative
status: active
summary: Normative RFC 2119 standards governing Code60's browser interface layout, interaction behavior, onboarding, chat experience, and accessibility.
updated: 2026-11-28
rule_prefix: UX
code_refs:
  - src/renderer/app.tsx
  - src/renderer/chat-page.tsx
  - src/renderer/carbon-conversation.tsx
  - src/renderer/agent-setup.tsx
  - src/renderer/carbon/application.scss
related:
  - KB-GOV-001
  - KB-GOV-002
tags:
  - ui
  - ux
  - governance
  - interface
  - accessibility
---

# UI and UX Standards

This policy governs Code60's browser user interface, layout density, interaction ergonomics, onboarding flows, and visual hierarchy. Backend trust boundaries remain governed by [SECURITY.md](../../SECURITY.md), and automated verification rules remain governed by [Testing and Verification Standards](testing-standards.md).

> The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119), as mandated by [CONSTITUTION.md](../../CONSTITUTION.md). Each normative stipulation appears on its own line with a unique identifier (`UX-<section>.<subsection>.<number>`).

## Contents

1. [Layout, navigation, and visual hierarchy](#1-layout-navigation-and-visual-hierarchy)
2. [Chat and conversation experience](#2-chat-and-conversation-experience)
3. [Onboarding, dialogs, and feedback](#3-onboarding-dialogs-and-feedback)
4. [Controls, accessibility, and theming](#4-controls-accessibility-and-theming)

## 1. Layout, navigation, and visual hierarchy

### 1.1 Workspace chrome and spatial density

- `UX-1.1.1` Page content SHOULD have one-inch left padding at desktop aspect ratios.
- `UX-1.1.2` Content width MUST NOT shift or change in response to the appearance or disappearance of a scrollbar (for example, reserve stable scrollbar gutters on scrollable containers).

### 1.2 Navigation and page headers

- `UX-1.2.1` Navigation groups, headings, and labels SHOULD NOT join two distinct concepts into a compound category (for example, "Jobs & Workflows"); when no single concept covers both items, they SHOULD be separated, and when a single unifying concept exists, it is RECOMMENDED to use that single concept unless doing so severely compromises understandability.
- `UX-1.2.2` Pages SHOULD be accessible from the left sidebar navigation hierarchy and SHOULD be placed under an existing category whenever possible.
- `UX-1.2.3` Vertical lists of named elements SHOULD be ordered conceptually according to the user's mental model or widespread conventions (for example, placing "Home" at the top of a navigation section), and SHOULD fall back to Roman alphanumeric order whenever no obvious conceptual order exists.
- `UX-1.2.4` When a vertical list of named elements combines conceptually ordered and alphanumerically ordered items, the conceptually ordered items MUST appear at the top followed by the alphanumerically ordered items at the bottom, and the ordering rationale SHOULD be documented in a non-user-visible code comment when possible.
- `UX-1.2.5` Page titles SHOULD follow generally accepted title-case rules.

### 1.3 Page header "Actions" dropdown

- `UX-1.3.1` Secondary, infrequent, equal-weight, or destructive page-level actions (for example, Archive, Duplicate, Export, Reset, or Delete) SHOULD be grouped in a `PageHeader` `MenuButton` labeled `"Actions"`.
- `UX-1.3.2` Page headers MUST NOT be crowded with multiple loose action buttons; when a page has one clear primary constructive call to action (for example, Create or Save), the header SHOULD render at most one `kind="primary"` button on the far right and group additional page-level actions into the `"Actions"` dropdown to its left (or MAY use a `ComboButton` when horizontal space is tight).
- `UX-1.3.3` When all page-level actions carry equal weight, the header SHOULD place them inside a single `"Actions"` `MenuButton`, and on narrow viewports page-level actions SHOULD collapse into the `"Actions"` dropdown rather than wrapping or clipping buttons.
- `UX-1.3.4` Destructive page-level actions MUST remain inside the `"Actions"` dropdown and MUST NOT be rendered as a filled `kind="danger"` button beside a `kind="primary"` button in a page header.
- `UX-1.3.5` Inside the `"Actions"` dropdown, destructive items MUST appear at the bottom, separated by a `MenuItemDivider`, styled with `kind="danger"`, and moderate- or high-impact deletions MUST be confirmed via a danger `Modal` with default focus on Cancel.
- `UX-1.3.6` The page header `"Actions"` dropdown MUST contain only true page-level actions and MUST NOT contain row- or item-scoped actions on list or collection pages (place item actions in each row's `OverflowMenu` and bulk actions in the `DataTable` `TableBatchActions` bar when rows are selected).
- `UX-1.3.7` Global icon-only utilities (for example, Refresh, Settings, or Help) and navigation or view switches MUST NOT be placed in the `"Actions"` dropdown and SHOULD use the header action bar (`actionBarItems`), table toolbar, or tabs instead.

## 2. Chat and conversation experience

### 2.1 Transcript layout and scroll behavior

- `UX-2.1.1` Error, warning, and requirement messages triggered by agent or user activity within a chat SHOULD appear inline as messages within the chat transcript rather than as toasts, header banners, or other modalities outside the chat.

### 2.2 Composer and prompt controls

## 3. Onboarding, dialogs, and feedback

### 3.1 First-time setup and provider connection

### 3.2 Modals, status indicators, and copy

- `UX-3.2.1` Application prose MUST NOT use em dashes (`—`) or middle dots (`·`).
- `UX-3.2.2` Titles for loading displays MUST use a gerund (for example, "Running check" instead of "Run check").
- `UX-3.2.3` Dates and times SHOULD be displayed in the user's configured or detected timezone using the format "November 5th, 2026, 8:00 AM" by default, and SHOULD append the timezone abbreviation (for example, "November 5th, 2026, 8:00 AM MST") whenever there is reason not to assume the user's current timezone or when the specific UI specifies a different timezone.
- `UX-3.2.4` ISO-8601 datetime strings MAY be used when displaying a literal or raw value, or when the user is copying a system-generated datetime.
- `UX-3.2.5` "Refresh" buttons SHOULD be accompanied by a time indicator showing when the check last ran, formatted as "Last checked: <time>" using a concise relative or local time (for example, "Last checked: 10s ago", "Last checked: Yesterday", or "Last checked: 8:00 PM").
- `UX-3.2.6` Explanatory text MUST NOT be shown by default unless it is placed behind a tooltip (or toggletip) or is part of dedicated tutorial or documentation content.
- `UX-3.2.7` Action labels SHOULD NOT repeat the object of the action when it is implicitly obvious from surrounding context (for example, use "Delete" instead of "Delete Contact" on a "Contacts" page), unless omitting the object would make the target ambiguous to the user.

## 4. Controls, accessibility, and theming

### 4.1 Interaction, keyboard focus, and themes

- `UX-4.1.1` UI components, layout patterns, and visual styling MUST follow IBM Carbon Design System rules, except where Code60 has a clearly established precedent or a documented exception.
- `UX-4.1.2` Text and numerical inputs SHOULD be sized to accommodate the reasonably high end of expected real-world input length and SHOULD NOT expand to 100% container width by default.
- `UX-4.1.3` Large actions or large collections of actions SHOULD NOT be triggered automatically simply by loading or navigating to a page; they SHOULD require an explicit user trigger.
- `UX-4.1.4` Tags and pills MUST NOT be used to display attributes or metadata about an entity; entity information SHOULD instead be presented in a card with clearly labeled fields (for example, key-value pairs for ID, access, scope, or source rather than a row of tag pills).

### 4.2 Tooltips

- `UX-4.2.1` A `Tooltip` or `DefinitionTooltip` MUST contain non-interactive content only and MUST NOT include links, buttons, or focusable controls; interactive disclosures MUST use a `Toggletip` instead.
- `UX-4.2.2` Tooltips MUST remain supplemental and MUST NOT hide essential instructions, error messages, or mandatory workflow steps; information the user needs to succeed MUST be displayed inline (for example, as helper text) or in a dialog.
- `UX-4.2.3` Icon-button tooltips SHOULD be brief (1 to 2 words) and name the action (for example, Edit, Refresh, or Delete).
- `UX-4.2.4` Controls MUST NOT carry a tooltip that merely repeats a visible label already shown on the control.
- `UX-4.2.5` Tooltips SHOULD use a 400 ms display delay.
