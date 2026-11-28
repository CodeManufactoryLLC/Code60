# Code60 UI and UX Standards Adherence Audit

**Audit Date:** November 28th, 2026  
**Branch / Commit:** `first-time-ux` (`025940b` + uncommitted `UX-4.1.4` addition in `KB-GOV-003`)  
**Normative Baseline:** [knowledge/governance/ui-ux-standards.md](../knowledge/governance/ui-ux-standards.md) (`KB-GOV-003`, 31 stipulations: `UX-1.1.1` through `UX-4.2.5`, bound by [CONSTITUTION.md](../CONSTITUTION.md) `CON-6.1.1`–`CON-6.1.3`)  
**Audit Mode:** Read-only baseline assessment (no application code or style fixes applied)

---

## 1. Methodology and Scope

This audit combined five independent read-only verification passes:

1. **Automated Quantitative Sweep:** Scanned all **246** non-test files under `src/renderer/` (`.ts`, `.tsx`, `.css`, `.scss`) for mechanical indicators (`—`, `·`, `<Tag>`, `title=`, `data-tooltip`, `<Tooltip>`/`<Toggletip>`, `scrollbar-gutter`, `toLocale*`/`Intl.DateTimeFormat`, `toISOString`).
2. **Track A (Layout, CSS, Carbon Alignment & Input Sizing):** Inspected all 30 stylesheets (`src/renderer/carbon/*.scss`, `src/renderer/styles/*.css`, `src/renderer/tactics.css`), Carbon wrappers (`src/renderer/carbon/*.tsx`), and every text/numeric input component across `src/renderer/`.
3. **Track B (Navigation, Information Architecture & Page Header Actions):** Audited `src/contracts/navigation.ts`, `src/renderer/navigation*.ts`, `src/renderer/page-tabs.tsx`, `src/renderer/content-page-header.tsx`, `src/renderer/anchored-menu.tsx`, and every page's header, title casing, list ordering, and destructive-action flow across all **34 pages** and **7 settings sections**.
4. **Track C (Chat Feedback, Copy, Loading Titles, Dates, Refresh & Auto-Load):** Inspected chat workspaces, modals, notifications, date formatters, Refresh triggers, default explanatory copy, action-label conciseness, and on-mount/`active` `useEffect` triggers across all renderer modules.
5. **Track D (Entity Metadata Tags/Pills & Tooltips):** Inventoried all 36 Carbon `<Tag>` usages, all custom pill/badge/chip components, the custom `Tooltips` engine in `src/renderer/overlays.tsx`, Carbon implicit icon tooltips, and all native `title=` attributes.
6. **Track E (Live Browser Runtime Sampling):** Inspected the live running dev container at `http://127.0.0.1:41920/` at desktop (`1440×900`) and narrow (`640×900`) viewports across 17 live views to verify computed `padding-left`, scrollbar gutter reservation, input pixel widths, visible tags, auto-triggered page-load spinners, and narrow-viewport overflow behavior.

---

## 2. Executive Summary and Compliance Scorecard

### 2.1 Overall Verdict Distribution (31 Stipulations)

| Normative Level | Total | Pass | Partial | Fail |
| :--- | :---: | :---: | :---: | :---: |
| **`MUST` / `MUST NOT`** | 15 | 1 | 1 | 13 |
| **`SHOULD` / `SHOULD NOT`** | 15 | 0 | 4 | 11 |
| **`MAY`** | 1 | 0 | 1 | 0 |
| **All Stipulations** | **31** | **1 (3%)** | **6 (19%)** | **24 (77%)** |

### 2.2 Scorecard by `KB-GOV-003` Section

| Section | Rules | Pass | Partial | Fail | Primary Systemic Gap |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **1.1 Workspace chrome & spatial density** | 2 | 0 | 1 | 1 | `100px` desktop inset (+16px on table bars) vs `96px`; 16+ vertical scroll containers lack `scrollbar-gutter: stable` while `accessibility.css` forces 14px classic scrollbars. |
| **1.2 Navigation & page headers** | 5 | 0 | 3 | 2 | 18 of 34 pages are unreachable from the left sidebar (`MCP Servers` is duplicated); mixed/unsorted lists lack rationale comments; 6 dynamic/subview `<h1>` titles use sentence case. |
| **1.3 Page header "Actions" dropdown** | 7 | 0 | 1 | 6 | `ContentPageHeader` uses an icon-only `overflow-menu--horizontal` button on the left (zero `MenuButton` `"Actions"`, no far-right primary CTA slot, no `MenuItemDivider`, no narrow collapse); 10 pages dump Refresh/view/nav utilities into header actions. |
| **2.1 Transcript layout & scroll behavior** | 1 | 0 | 0 | 1 | Chat/worker errors, warnings, and Git/Undo/tactic requirements render in `.error-banner`/`.warning-banner`, composer footers, sidebar banners, and global toasts outside the transcript. |
| **3.2 Modals, status indicators & copy** | 7 | 0 | 1 | 6 | 47 em dashes and 52 middle dots across renderer code; 0 of 25 date formatters use `"November 5th, 2026, 8:00 AM"`; 0 of 22 Refresh/Check controls show `"Last checked: <time>"`; widespread default explanatory copy and redundant object names in button labels. |
| **4.1 Interaction, keyboard focus & themes** | 4 | 0 | 0 | 4 | Global focus-ring suppression without documented exception; 0 `<NumberInput>` usages; inputs default to 100% container width (up to `>900px`); Health Check auto-runs 17 checks on page load; 29 of 36 `<Tag>` instances plus custom `.memory-tag` pills display entity attributes. |
| **4.2 Tooltips** | 5 | 1 | 0 | 4 | Non-interactive content passes (`UX-4.2.1`), but 0 tooltips use a 400 ms delay (500 ms custom / 100 ms Carbon / OS native), 18 icon-button sites exceed 2 words, 6 control groups repeat visible labels, 16 `.icon-button` controls emit dual overlapping tooltips, and 8+ patterns hide essential blockers/warnings solely in tooltips. |

### 2.3 Top High-Leverage Systemic Root Causes

Fixing **eight shared primitives** will resolve a large majority of findings across dozens of pages at once:

1. **`ContentPageHeader` & `AnchoredMenu`** (`src/renderer/content-page-header.tsx`, `src/renderer/carbon/dropdown-menu.tsx`, `src/renderer/anchored-menu.tsx`): Upgrading to Carbon `PageHeader` layout with a far-right primary CTA slot, an `"Actions"` `MenuButton` to its left, `actionBarItems` for utilities/refresh, `MenuItemDivider` before bottom `kind="danger"` items, and narrow-viewport collapse addresses `UX-1.3.1`–`UX-1.3.7` across 14+ pages simultaneously.
2. **Global Tooltip Engine & Carbon `enterDelayMs`** (`src/renderer/overlays.tsx:256-401`, `src/renderer/modal.tsx:150`, `src/renderer/carbon-chat-history.tsx`): Changing the delay from `500 ms` (and Carbon's `100 ms` default) to `400 ms`, removing duplicate `title=` attributes from `.icon-button` controls and labeled sidebar tabs, and shortening shared icon-button labels (`Close`, `Actions`) resolves most of `UX-4.2.3`–`UX-4.2.5`.
3. **Shared Date/Time Formatter & `"Last checked"` Helper** (new shared renderer utility): Replacing 25 ad-hoc `toLocale*` / `Intl.DateTimeFormat` / raw ISO sites with one `"November 5th, 2026, 8:00 AM"` (+ optional timezone) formatter and one `RefreshButton` + `"Last checked: <time>"` primitive resolves `UX-3.2.3`, `UX-3.2.4`, and `UX-3.2.5`.
4. **Global Layout & Scrollbar CSS** (`src/renderer/carbon/application.scss`, `src/renderer/styles/*.css`): Changing `100px` to `96px` (`6rem`), removing extra `var(--page-padding)` offsets on table bars/banners, and adding `scrollbar-gutter: stable` to the 16 missing vertical scroll containers resolves `UX-1.1.1` and `UX-1.1.2`.
5. **Carbon Form Wrappers & Focus Rings** (`src/renderer/carbon/fields.tsx`, `src/renderer/carbon/application.scss:1498-1661`): Restoring Carbon focus rings (or documenting an approved exception in `KB-GOV-003`), introducing Carbon `<NumberInput>` and content-sized input width tokens (`sm`/`md`/`lg` by real-world field length), and replacing legacy `.error-banner` / `<details>` / `<Checkbox role="switch">` addresses `UX-4.1.1` and `UX-4.1.2`.
6. **Shared Entity Metadata Card Primitive**: Replacing `<Tag>` / `.memory-tag` metadata rows in Internal Prompts, Health Check, Heartbeat, Memory Inspector, Vector Search, Workflows, and Scheduled Jobs with a reusable Carbon `Tile` key-value field grid resolves `UX-4.1.4`.
7. **Sidebar IA & Ordering Audit** (`src/renderer/page-tabs.tsx:344-364`, `src/contracts/navigation.ts`): Reconciling the 18 pages missing from `sidebarGroups`, removing the duplicate `MCP Servers` entry, and enforcing conceptual-top / alphanumeric-bottom ordering with comments resolves `UX-1.2.2`–`UX-1.2.4`.
8. **Prose Punctuation & Page-Load Side Effects**: Sweeping the 47 em dashes and 52 middle dots (`UX-3.2.1`) and switching Health Check (`snapshot` instead of `run` on mount), Worktrees, and global transcript hydration to explicit triggers (`UX-4.1.3`).

---

## 3. Live Browser Runtime Sampling Summary (`http://127.0.0.1:41920/`)

Verified live at desktop (`1440×900`, docked sidebar `w = 256px`) and narrow (`640×900`, collapsed sidebar, `.page-panel` `x = 16px, w = 608px`) viewports across 17 views:

| Measured Metric | Observed Desktop (`1440×900`) / Narrow (`640×900`) Behavior | Relevant Rules |
| :--- | :--- | :--- |
| **Desktop Left Inset** | All 15 non-chat audited pages start `.page-panel` at `x = 356px` (`100px` from `256px` sidebar right edge, `+4px` over `96px`). Inner `<h2>` / content blocks sit at `x = 372px–396px` (`116px–140px`). Chat starts flush at `x = 256px` (intentional full-bleed 3-pane layout). | `UX-1.1.1` |
| **Scrollbar Gutter Reservation** | Compliant containers (`Commands` `.commands-scroll`, `Health Check` `.health-table-scroll`) reserve exactly `14px` (`1070px -> 1056px`), matching `accessibility.css:171`. `.workflows-page`, `.mcp-servers-page`, and `.health-table-scroll` lack `scrollbar-gutter: stable`. | `UX-1.1.2` |
| **Narrow-Viewport Header Actions (`640×900`)** | Action buttons never collapse into an `"Actions"` dropdown. On **Scheduled Jobs**, `Refresh` (`82px`) and `New scheduled job` (`202px`) remain side-by-side while the table clips horizontally (`Actions` cut to `A...`). On **Health Check**, `Recheck passive` (`186px`) and `Run all checks` (`173px`) stay side-by-side while columns past `Mode` clip right. On **Workflows**, `Refresh` and `New workflow` stack vertically. | `UX-1.3.2`, `UX-1.3.3` |
| **Input & Select Widths** | **Commands**: 3× `.cds--text-input` at `640/640px (100%)`; **Appearance**: Theme `<select>` at `736/736px (100%)` (only Accent swatch input is compact at `64/285.5px`); **Health Check**: Search `554/554px (100%)`, dropdowns `208/208px (100%)`; **Heartbeat**: Search `490/490px (100%)`. | `UX-4.1.2` |
| **Auto-Triggered Checks on Load** | Navigating to **Health Check** immediately triggered **4 spinners**, **7** `POST /api/operation` calls, and popped a `"Warning · Health check complete: 15 healthy, 1 warning, 0 issues."` toast without clicking any button. **Scheduled Jobs** showed 4 transient spinners (5 calls) and **System Manager** showed 1 spinner on load. **Heartbeat**, **Usage**, and **Updates** showed 0 spinners. | `UX-4.1.3` |
| **Live Entity Metadata Tags** | **Health Check**: `18` `.cds--tag` badges (`17× Passive`, `1× Active probe`); **Heartbeat**: `10` `.cds--tag` badges (`Scheduler-Triggered`, `Health`, `Disk`, `Scheduler`, `Runs`, `Sidecars`, `Temp files`, `Worktrees`); **Internal Prompts**: `5` metadata pills (`contract.operating`, `Editable`, `Project chats`, plus list `Read-only` indicators). | `UX-4.1.4` |
| **Refresh vs `"Last checked"`** | **Scheduled Jobs**, **Workflows**, and **Vector Search** show visible `Refresh` buttons with zero timestamp; **Health Check** shows `"Last completed: Nov 28, 08:53:41 AM"` (wrong label and date format). | `UX-3.2.3`, `UX-3.2.5` |

---

## 4. Rule-by-Rule Adherence Matrix (`UX-1.1.1` – `UX-4.2.5`)

### Section 1.1 — Workspace Chrome and Spatial Density

#### `UX-1.1.1` — Desktop One-Inch (`96px` / `6rem`) Left Padding
- **Normative Level:** `SHOULD` | **Verdict:** **Partial**
- **Summary:** Standard desktop pages align at **`100px`** (`4px` wider than CSS `1in` = `96px`) via `.product-page-grid` in `src/renderer/carbon/application.scss:635-641`. Several shared table bars, banners, and the memory inspector add another `16px` (`116px` total), breaking left-edge alignment with page headings. Chat (`data-chat-active`), Splash, and Browser Pairing are intentional full-bleed/centered exceptions.

| Location | Component / Selector | Current Behavior | Adherence Gap |
| :--- | :--- | :--- | :--- |
| `src/renderer/carbon/application.scss:635-641` | `.product-page-grid` (`> 42rem`) | `padding-inline-start: calc(100px - var(--cds-grid-gutter-start))` (live measured: `100px`) | Uses `100px` instead of `96px` (`6rem` / `1in`) across all non-chat pages. |
| `src/renderer/styles/tables.css:55-64` | `.table-controls`, `.table-filter-bar` | `padding: 8px var(--page-padding)` (`+16px`) | Shifts scope/filter bars to `116px` on `Sessions`, `Configurations`, `Logs`, `Polling`, `Worktrees`, `Messages`, `Events`, `Memories`, and `Commands`. |
| `src/renderer/styles/tables.css:307,335` | `.table-pager`, `.table-empty`, `.table-notice` | `padding: 4px var(--page-padding)` (`+16px`) | Shifts pagers and empty notices to `116px` on server-paged DataTables. |
| `src/renderer/styles/layout.css:169-171` | `.page-panel > :is(.error-banner, .warning-banner)` | `margin: 8px var(--page-padding) 0` (`+16px`) | Misaligns banners on `Sessions`, `Configurations`, and `Internal Prompts`. |
| `src/renderer/styles/memory.css:20-22` | `.settings-card > .memory-inspector` | `padding: 12px 16px 0` (`+16px`) | Not zeroed alongside `.settings-card` in `application.scss:683`. |

---

#### `UX-1.1.2` — No Content Width Shift from Scrollbar Appearance/Disappearance
- **Normative Level:** `MUST NOT` | **Verdict:** **Fail**
- **Summary:** `src/renderer/styles/accessibility.css:170-186` defines custom `::-webkit-scrollbar { width: 14px; height: 14px; }`, forcing classic 14px layout-consuming scrollbars even on macOS overlay-scrollbar hosts. While 42 CSS rules set `scrollbar-gutter: stable` (or `stable both-edges`), **16+ active vertical scroll containers** omit it or explicitly reset it to `scrollbar-gutter: auto`, causing a measurable 14px content-width jump whenever vertical overflow toggles.

| Location | Container / Selector | Current CSS | Affected Surface |
| :--- | :--- | :--- | :--- |
| `src/renderer/carbon/application.scss:1061` | `#navigation-sidebar-content` | `overflow-y: auto` (no gutter) | Global left sidebar (expanding/collapsing groups shifts every nav row) |
| `src/renderer/carbon/application.scss:225` | `.code60-modal .cds--modal-content` | `overflow: auto` (no gutter) | **All modals** (`src/renderer/modal.tsx`) |
| `src/renderer/carbon/application.scss:272-278` | `.command-palette .command-palette-list` | `overflow-y: auto` (no gutter) | Command Palette (`Cmd+K`) |
| `src/renderer/carbon/application.scss:942-948` | `.carbon-app .alert-list` | `overflow-y: auto` (no gutter) | Alert Bell popover |
| `src/renderer/carbon/application.scss:523` | `.host-picker .picker-contents [role='listbox']` | `overflow-y: auto` (no gutter) | Database & Project Host Picker modals |
| `src/renderer/carbon/application.scss:603` | `.table-preview-grid` | `overflow: auto` (no gutter) | Table Settings modal |
| `src/renderer/carbon/application.scss:693-698` | `.chat-workspace-body` | **`scrollbar-gutter: auto`** | Overrides `files.css:211` `stable`; shifts chat on narrow viewports |
| `src/renderer/carbon/application.scss:809-812` | `.chat-conversations .composer` (`max-height: 30rem`) | `overflow-y: auto` (no gutter) | Short-viewport chat composer |
| `src/renderer/carbon/scheduled-jobs.scss:15,28` | `.carbon-scheduled-jobs`, `.carbon-job-prompt` | `overflow: auto` (no gutter) | Scheduled Jobs page & job prompt viewer |
| `src/renderer/styles/mcp-connectors.css:1-6,45-50` | `.mcp-workspace`, `.mcp-backup-preview` | `overflow: auto` (no gutter) | MCP Servers page & backup preview modal |
| `src/renderer/styles/workflows.css:1-7,72-77` | `.workflows-page`, `.workflow-form dialog` | `overflow: auto` (no gutter) | Workflows page & form dialogs |
| `src/renderer/styles/files.css:150-156` | `.file-panel-empty` | `overflow: auto` (no gutter) | Chat File Panel empty state |
| `src/renderer/styles/search.css:360-365` | `.search-source-detail pre` | `overflow: auto` (no gutter) | Search source detail preview |
| `src/renderer/carbon/application.scss:149-156` | `.cds--list-box__menu` | Default Carbon scroll (no gutter) | All Carbon Dropdown / ComboBox popups |
| `src/renderer/styles/overlays.css:119-124` & `layout.css:97` | `.setup-dialog`, `.workspace-breadcrumbs` | Explicit `scrollbar-gutter: auto` | Legacy classes in active stylesheets |

---

### Section 1.2 — Navigation and Page Headers

#### `UX-1.2.1` — Avoid Compound Categories, Headings, and Labels
- **Normative Level:** `SHOULD NOT` | **Verdict:** **Partial**
- **Summary:** All 8 left-sidebar group labels, 34 page labels, and 7 settings section labels are single-concept and compliant. Compound `&`, `/`, and `and` categories/headings appear inside 13 page/component files.

| Location | Page / Component | Compound Label / Heading |
| :--- | :--- | :--- |
| `src/contracts/health-check.ts:17-22` (used `health-check.tsx:79-82,1116,1220`) | Health Check | `"Services & connectivity"`, `"Agent providers & toolchain"`, `"Relay, database & storage safety"`, `"Memory, embeddings & MCP"`, `"Disk space & quotas"` |
| `src/renderer/health-check.tsx:87,424,495,523,542,563,574,1053` | Health Check | `"Warnings and issues"`, `"CPU & architecture"`, `"Network & proxy"`, `"Code60 & Gateway"`, `"Runtime & protocols"`, `"Embeddings & ONNX"`, `"Shell & PATH"`, `"Include host & network details..."` |
| `src/renderer/usage-page.tsx:527,628,726,844,850,967,982,1000,1016,1107,1111,1224,1228,1394` | Usage | `"Cached / Re-read"`, `"Provider / Model"`, `"Context & Tools"`, `"Tool calls / waves"`, `"Attribution & Reported"`, `"(3-tier methodology & privacy)"` |
| `src/renderer/vector-search-page.tsx:361` | Vector Search | `"Branch / Commit"` |
| `src/renderer/events.tsx:26` | Events | `"Status / outcome"` |
| `src/renderer/polling.tsx:358` | Polling | `"Active and idle"` |
| `src/renderer/data-table.tsx:413` & `table-controls.tsx:102` | DataTable | `"Column filter and sort"` / `${title} filter and sort` |
| `src/renderer/table-settings.tsx:293` | Table Settings | `"Column order and width"` |
| `src/renderer/updates.tsx:43` | Updates | `"Reconnect and recover"` |
| `src/renderer/rag.tsx:137` | Retrieval Tests | `"Conversations / chunks"` |
| `src/renderer/workflow-player.tsx:526` | Workflows | `"Repair and retry feedback"` |
| `src/renderer/automation-job.tsx:91` | Scheduled Jobs | `"Repairs / retries"` |
| `src/renderer/plan-panel.tsx:186,227` | Plan Panel | `"Assumptions & open questions"`, `"Verification & completion criteria"` |

---

#### `UX-1.2.2` — Left Sidebar Navigation Accessibility
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** Only **16 of 34 pages** (plus all 7 settings sections) are accessible from the left sidebar (`src/renderer/page-tabs.tsx:344-364, 535-568`). **18 pages** are unreachable from the left sidebar (only accessible via Command Palette, header logo, or in-page links), and `MCP Servers` is duplicated under both `Connect` and `Customize`.

| Status | Count | Pages / Sections |
| :--- | :---: | :--- |
| **In Left Sidebar** | 16 pages + 7 settings | `Chat` (top); `Automate` (`Scheduled Jobs`, `Workflows`); `Connect` (`MCP Servers`, `Providers`); `Context` (`Vector Search`, `Memory`, `Commands`, `Internal Prompts`); `Customize` (`Custom Assistants`, `MCP Servers` [duplicate]); `Personalize` (`Appearance`, `Table Defaults`, `Text`); `Manage` (`About`, `Health Check`, `Heartbeat`, `Polling`, `System Manager`, `Updates`, `Usage`); `Contributor Tools` (`Memory Tester`, `Retrieval Tests`); `Experiments` (`Web Server (Beta)`) |
| **Missing from Left Sidebar** | **18 pages** | **Hubs (8):** `Home`, `Apps`, `Assistants`, `Settings` (hub), `Data Viewer` (`tables`), `Advanced`, `Experiments` (hub), `Contributor Tools` (page); **Core & Tools (2):** `Search`, `Files` (alias to chat + explorer); **Data Viewer Tables (8):** `Sessions`, `Configurations`, `Memories`, `Messages`, `Events`, `Logs`, `Worktrees`, `Polling` (monitor) |

---

#### `UX-1.2.3` — Conceptual vs Roman Alphanumeric Vertical List Ordering
- **Normative Level:** `SHOULD` | **Verdict:** **Partial**
- **Summary:** `staticChildren` (`navigation-tree.ts:68`), `PROMPT_DOMAINS` + prompt items (`prompt-editor.tsx:220-223`), and 7 of 8 sidebar sub-groups sort alphabetically cleanly. **11 vertical lists** follow neither alphabetical nor clear conceptual order:

| Location | List | Current Order | Issue |
| :--- | :--- | :--- | :--- |
| `src/renderer/page-tabs.tsx:344-364` | Top-level `sidebarGroups` | `Chat` -> `Automate`, `Connect`, `Context`, `Customize`, `Personalize`, `Manage`, `Contributor Tools`, `Experiments` | `Personalize` precedes `Manage`; `Contributor Tools` and `Experiments` sit at bottom. |
| `src/renderer/page-tabs.tsx:347` | `Context` sidebar group | `Vector Search`, `Memory`, `Commands`, `Internal Prompts` | V, M, C, I — neither alphabetical (`Commands`, `Internal Prompts`, `Memory`, `Vector Search`) nor documented conceptual order. |
| `src/renderer/home-page.tsx:35-67` | `HomePage` cards | `Relay`, `Custom Assistants`, `Search`, `Apps`, `Sessions` | Items after `Relay` are unsorted (`Apps`, `Custom Assistants`, `Search`, `Sessions`). |
| `src/renderer/commands-page.tsx:104-145` | `CommandsPage` list | `"New command"` -> snapshot order -> `"New command (unsaved)"` | Commands not sorted alphabetically; unsaved draft at bottom. |
| `src/renderer/providers-page.tsx:39-87` | `ProvidersPage` list | `setup?.enabled` insertion order (live: `Claude`, `Antigravity (Primary)`) | Primary provider not ordered conceptually at top; remainder not sorted. |
| `src/contracts/health-check.ts:6-23` | `GROUP_FILTER_OPTIONS` | `All categories`, `Services & connectivity`, `Background scheduler`, `Agent providers...`, `Relay...`, `Memory...`, `Disk...` | Unsorted categories with no conceptual rationale comment. |
| `src/contracts/heartbeat.ts:12-31` | `AREA_FILTER_OPTIONS` | `All areas`, `Health`, `Disk`, `Scheduler`, `Runs`, `Sidecars`, `Temp files`, `Worktrees` | `Health` before `Disk`, `Scheduler` before `Runs`. |
| `src/renderer/navigation.ts:70-95` | Command Palette `pageCommands` | Raw registration order from `src/contracts/navigation.ts` | Arbitrary file order instead of alphabetical. |
| `src/renderer/polling.tsx:23-29,247-280` | `PollingControls` fieldsets | `Run history`, `Agent config`, `Run configurations`, `Worktrees`, `Files`, `Charts` | Unsorted vertical list. |
| `src/renderer/search-page.tsx:27-35` | `typeLabels` filter | `All types`, `File`, `Project`, `Run`, `Prompt`, `Message`, `Thought` | Unsorted after `All types`. |
| `src/renderer/about-section.tsx:8-24` | `version-list` `<dl>` | `"Embedding execution"` separated from other `"Embedding *"` rows by `"ONNX Runtime*"` | Inconsistent grouping/order. |

---

#### `UX-1.2.4` — Hybrid List Ordering (Conceptual Top, Alphanumeric Bottom, Rationale Comment)
- **Normative Level:** `MUST` / `SHOULD` | **Verdict:** **Fail**
- **Summary:** Multiple hybrid vertical lists place conceptual items at the **bottom** instead of the top and omit code comments explaining their mixed ordering rationale (`UX-1.2.4`).

| Location | List | Violation |
| :--- | :--- | :--- |
| `src/renderer/page-tabs.tsx:344-364` | `sidebarGroups` | Places conceptual dev/experimental groups (`Contributor Tools`, `Experiments`) at the **bottom** (and `Personalize` before `Manage`) with **no code comment**. |
| `src/renderer/commands-page.tsx:104-145` | Commands sidebar | Places conceptual `"New command (unsaved)"` at the **bottom** instead of top; remainder not alphabetical; no code comment. |
| `src/renderer/home-page.tsx:35-67` | Home cards | Conceptual `"Relay"` at top, but bottom items (`Custom Assistants`, `Search`, `Apps`, `Sessions`) are not alphabetical; no code comment. |
| `src/renderer/providers-page.tsx:39-87` | Providers list | Does not place `(Primary)` at top followed by alphabetical remainder; no code comment. |
| `src/contracts/health-check.ts:6-23`, `src/contracts/heartbeat.ts:12-31`, `src/renderer/search-page.tsx:27-35` | Filter dropdowns | Conceptual `"All ..."` at top, but bottom options are not alphabetical; no code comments. |
| `src/renderer/chat-history-model.ts:110-171` | Chat history rail | Comments document Relay -> Custom Assistants (alpha) -> Projects, but `openProjects` are not sorted alphabetically and omit rationale for project order. |

---

#### `UX-1.2.5` — Title-Case Page Titles
- **Normative Level:** `SHOULD` | **Verdict:** **Partial**
- **Summary:** All 34 static page titles and all 7 settings section titles in `src/contracts/navigation.ts` follow title case (verified live). Six dynamic/subview `<h1>` page titles use sentence case:

| Location | Component | Current `<h1>` Text | Expected Title Case |
| :--- | :--- | :--- | :--- |
| `src/renderer/workflows.tsx:226` | `WorkflowsPage` (creating) | `"New workflow"` | `"New Workflow"` |
| `src/renderer/automation-form.tsx:192` | `AutomationForm` (new) | `"New scheduled job"` | `"New Scheduled Job"` |
| `src/renderer/automation-form.tsx:192` | `AutomationForm` (edit) | `"Edit scheduled job"` | `"Edit Scheduled Job"` |
| `src/renderer/browser-app.tsx:235` | `BrowserApp` (offline) | `"Backend unavailable"` | `"Backend Unavailable"` |
| `src/renderer/browser-app.tsx:249` | `BrowserApp` (lock screen) | `"Take control of Code60"` | `"Take Control of Code60"` |
| `src/renderer/browser-app.tsx:251` | `BrowserApp` (pairing) | `"Pair this browser"` | `"Pair This Browser"` |

---

### Section 1.3 — Page Header "Actions" Dropdown

#### `UX-1.3.1` — Use `PageHeader` `MenuButton` Labeled `"Actions"` for Secondary/Infrequent/Equal-Weight/Destructive Page Actions
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** `src/renderer/content-page-header.tsx:111-131` and `src/renderer/carbon/dropdown-menu.tsx:8-70` render a custom `<header className="content-page-heading">` with an **icon-only** `overflow-menu--horizontal` button (`label="${title} actions"`) instead of a Carbon `PageHeader` `MenuButton` labeled `"Actions"`. Zero `MenuButton` imports exist in `src/renderer/`. Additionally, 8 pages render secondary/equal-weight/destructive page actions as loose buttons or tabs outside any header dropdown (`mcp-servers.tsx:310-326`, `health-check.tsx:998-1067`, `heartbeat.tsx:463-498`, `usage-page.tsx:507,1356-1389`, `prompt-editor.tsx:445-478`, `commands-page.tsx:216-234`, `workflows.tsx:205-228`, `automations.tsx:290-351`).

#### `UX-1.3.2` — Uncrowded Header: At Most One Far-Right `kind="primary"` CTA with `"Actions"` to Its Left
- **Normative Level:** `MUST NOT` / `SHOULD` | **Verdict:** **Fail**
- **Summary:** `ContentPageHeader` (`content-page-header.tsx:89-138`) has no primary CTA slot, and `.content-page-heading` (`application.scss:665`) uses `justify-content: flex-start`, placing the icon menu directly next to the title on the left. Pages crowd toolbars/headers with multiple loose buttons or place primary CTAs on the left/body:
  - `src/renderer/mcp-servers.tsx:310-326`: Primary `"Add server"` on the left + secondary `"Edit JSON"` to its right.
  - `src/renderer/workflows.tsx:205-221`: Loose `.workflow-actions` (`"New workflow"` left + `"Refresh"`, or `"Workflow history"` + `"Refresh"`).
  - `src/renderer/health-check.tsx:998-1028` & `heartbeat.tsx:463-498`: Loose top summary buttons duplicating header menu items.
  - `src/renderer/vector-search-page.tsx:315-334`: Loose `"Refresh"` + `"Index repository"` inside tab body.
  - `src/renderer/automations.tsx:322-351`: Excluded from `ContentHeaderSlot` (`app-pages.tsx:774`); loose toolbar buttons below bare `<h1>`.
  - `src/renderer/commands-page.tsx:216-234` & `prompt-editor.tsx:445-478`: Three loose buttons (`Save` / `Discard changes` / `Delete` or `Reset to default`).
  - `src/renderer/providers-page.tsx:27-36`, `custom-agents.tsx:92`, `data-table.tsx:433-437`: Primary CTA placed below the page header instead of far-right of header.

#### `UX-1.3.3` — Equal-Weight Actions in `"Actions"` `MenuButton` + Narrow-Viewport Collapse
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** Zero `MenuButton` usages and zero narrow-viewport collapse media queries/logic exist in `content-page-header.tsx`, `dropdown-menu.tsx`, or stylesheets. Confirmed live at `640×900`: Scheduled Jobs and Health Check leave loose buttons side-by-side while clipping table columns horizontally, and Workflows stacks buttons vertically.

#### `UX-1.3.4` — Keep Destructive Page-Level Actions Inside `"Actions"` Dropdown
- **Normative Level:** `MUST` / `MUST NOT` | **Verdict:** **Partial**
- **Summary:** No page renders a filled `kind="danger"` button inside `ContentPageHeader` next to `kind="primary"`, and 7 pages keep their clear/reset/stop actions inside the header dropdown. Violations (destructive page/editor actions rendered loosely outside `"Actions"`):
  - `src/renderer/commands-page.tsx:216-234`: Loose `"Delete"` (`kind="danger--ghost"`) beside `"Save"` (`kind="primary"`).
  - `src/renderer/prompt-editor.tsx:445-478`: Loose `"Reset to default"` (`kind="danger--ghost"`) beside `"Save"` (`kind="primary"`).
  - `src/renderer/heartbeat.tsx:467-474`: Loose `"Cancel heartbeat"` (`kind="danger--tertiary"`).
  - `src/renderer/health-check.tsx:1000-1007`: Loose `"Cancel running"` (`kind="danger--ghost"`).
  - `src/renderer/polling.tsx:250-258,281-288`: Loose per-fieldset `"Reset"` buttons.
  - *(Modal action bar)* `src/renderer/memory.tsx:390-397`: `"Forget"` maps to filled `kind="danger"` (`carbon/button.tsx:14,24`) alongside non-destructive actions.

#### `UX-1.3.5` — Destructive Dropdown Items at Bottom, `MenuItemDivider`, `kind="danger"`, Danger `Modal` with Default Focus on Cancel
- **Normative Level:** `MUST` | **Verdict:** **Fail**
- **Summary:** Major deletions mediated via `BrowserInteraction` (`browser-app.tsx:70-102`) and MCP/Workflow modals (`mcp-workspace.tsx:725-788`, `mcp-servers.tsx:521-561`, `workflow-player.tsx:574-602`) properly confirm with a danger `Modal` focusing `.cds--btn--secondary` (`Cancel`). However, dropdown styling, ordering, dividers, and four destructive actions fail:

| Defect Category | Locations | Details |
| :--- | :--- | :--- |
| **Missing `MenuItemDivider` (0 of 14 menus)** | `src/renderer/anchored-menu.tsx:1,126-148`, `src/renderer/actions-menu.tsx:32` | `MenuItemDivider` is never imported or rendered; `ActionsMenu` flattens `groups.flat()`. |
| **Missing `danger: true` (`kind="danger"`)** | `usage-page.tsx:388-393` (`Clear usage history`), `logs.tsx:211` (`Clear logs`), `rag.tsx:116-121` (`Clear index`), `polling.tsx:228-236` (`Reset polling defaults`), `app-pages.tsx:678-697` (`Stop leftover agent`, `Stop all runs`), `episodic-memory.tsx:174-184` (`Clear`), plus row items `provider-menu.tsx:55-60` (`Disconnect`) and `custom-agents.tsx:136-144` (`Archive`) | Destructive items render as standard menu items. |
| **Destructive items not at bottom** | `mcp-workspace.tsx:336-385` (`Reset this configuration`, `Reset User and this project` in middle above 3 non-destructive items); `polling.tsx:227-240` (`Reset polling defaults` above `Open polling monitor`); `provider-menu.tsx:54-67` (`Disconnect` above `Set as Primary`) | Destructive actions appear at top or middle of menu. |
| **Missing danger `Modal` confirmation** | `polling.tsx:229-236` (`Reset polling defaults`), `app-pages.tsx:681-685` (`Stop leftover agent`), `provider-menu.tsx:56-60` (`Disconnect`), `system-manager.tsx:226,406` (`Close terminal`) | Execute immediately without confirmation modal. |

#### `UX-1.3.6` — Page-Level Actions Only in `"Actions"` Dropdown; Row `OverflowMenu` and `TableBatchActions` on List Pages
- **Normative Level:** `MUST` / `MUST NOT` | **Verdict:** **Fail**
- **Findings:**
  - `src/renderer/app-pages.tsx:677-687` (`Sessions`): Places row-scoped `"Stop leftover agent"` (acting on selected `run`) inside `SessionsTable` `pageActions`.
  - `src/renderer/data-table.tsx:578-585,601-612` (9 DataTable pages): Uses radio single-selection with custom `"Actions"` chevron buttons instead of Carbon `OverflowMenu` (only `automation-job.tsx:196` uses `OverflowMenu`), and implements **zero `TableBatchActions`**.
  - `src/renderer/health-check.tsx:1248-1310` & `vector-search-page.tsx:422-441`: Multi-action table rows render inline buttons instead of `OverflowMenu`.

#### `UX-1.3.7` — No Utilities or Navigation/View Switches in `"Actions"` Dropdown
- **Normative Level:** `MUST NOT` / `SHOULD` | **Verdict:** **Fail**
- **Summary:** `ContentPageHeader` lacks an `actionBarItems` slot, resulting in **10 pages** placing Refresh utilities, navigation links, or view toggles inside the header `"Actions"` dropdown:

| Location | Page / Section | Disallowed Header Dropdown Item |
| :--- | :--- | :--- |
| `src/renderer/memory.tsx:106-118` | Settings -> Memory | `"Refresh"` (utility) |
| `src/renderer/memories.tsx:195-205` | Memories | `"Refresh memories"` (utility) |
| `src/renderer/logs.tsx:198-212` | Logs | `"Refresh logs"` / `"New records available..."` (utility) & `"Pause viewing"` / `"Resume viewing"` (view toggle) |
| `src/renderer/usage-page.tsx:381-387` | Usage | `"Refresh"` (utility) |
| `src/renderer/system-manager.tsx:257-267` | System Manager | `"Refresh Backend Service"` (utility) |
| `src/renderer/mcp-servers.tsx:358-368` | MCP Servers | `"Reload configurations"` (utility) |
| `src/renderer/health-check.tsx:939-945` | Health Check | `"Recheck passive"` (utility) |
| `src/renderer/polling.tsx:237-240` | Settings -> Polling | `"Open polling monitor"` (navigation switch) |
| `src/renderer/custom-agents.tsx:65-78` | Custom Assistants | `"Archived"` / `"Active assistants"` (view switch) |
| `src/renderer/episodic-memory.tsx:167-173` | Memory Tester | `"Edit prompt"` (panel view toggle) |

---

### Section 2.1 — Transcript Layout and Scroll Behavior

#### `UX-2.1.1` — Chat-Triggered Errors, Warnings, and Requirements Inline in Transcript
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** While `PendingApprovals` (`chat-page.tsx:772-785`, `worker-chat.tsx:314-319`) and `revisionFlow.footer` (`chat-page.tsx:753`) render inside `<EmbeddedChat>`, almost all chat errors, warnings, and prerequisites render outside the transcript in banners, composer footers, sidebar error strips, or global toasts:

| Location | Component | Current Modality Outside Transcript |
| :--- | :--- | :--- |
| `src/renderer/chat-page.tsx:530-554` | `ChatPage` | `GitReadinessNotice`, `.error-banner` (send/draft/run failures), `.warning-banner` (history not saved) above `.orchestration-chat-body` |
| `src/renderer/chat-page.tsx:468-475,494-498` & `tactics.tsx:327-331` | `ChatPage` composer footer | Undo recovery alert, `"No matching command..."` status, unavailable tactic requirement inside composer footer |
| `src/renderer/worker-chat.tsx:152-165,198-224` | `WorkerChat` | `GitReadinessNotice`, workspace status strip, `.error-banner`, direct-folder `.warning-banner` above transcript; deleted-worktree/blocker messages in composer footer |
| `src/renderer/carbon-conversation.tsx:219,332,376` | `CarbonConversation` | `<p role="alert">` above `.embedded-chat` |
| `src/renderer/carbon-chat-history.tsx:154-158` | Chat history sidebar | `.error-banner.chat-history-error` for chat rename/archive/select failures |
| `src/renderer/chat-workspace.tsx:176,218-227` & `project-workspace.ts:115,278,351,372` | `ChatWorkspace` / `useProjectWorkspace` | Calls global `setError(...)` (invisible in Chat tab) and `notify(..., "error")` toast for file browse errors; opens `GitSetupDialog` modal |
| `src/renderer/app.tsx:217,340,359,365,427-433` & `page-tabs.tsx:169-173` | `App` / `PageTabBar` | Global toasts for Relay/conversation errors, global `<DatabaseNotice />` banner, and header inline error for `auto-approve` |

---

### Section 3.2 — Modals, Status Indicators, and Copy

#### `UX-3.2.1` — No Em Dashes (`—`) or Middle Dots (`·`) in Application Prose
- **Normative Level:** `MUST NOT` | **Verdict:** **Fail**
- **Summary:** Automated sweep counted **47** em-dash lines and **52** middle-dot lines in non-test `src/renderer/` code across **24 files**. Separating true UI prose/titles/labels/separators from blank table-cell fallbacks:
  - **Em dashes (`—`) in UI prose/titles/labels (16 sites):** `usage-page.tsx:1396,1401,1406,1414`; `heartbeat.tsx:795,920`; `mcp-recovery.tsx:186`; `mcp-authentication.tsx:339,451,489`; `mcp-runtime.tsx:249,495`; `mcp-servers.tsx:462`; `mcp-workspace.tsx:516,696,767,772`.
  - **Middle dots (`·`) in UI prose/labels/tooltips/metadata (24 files):** `activity-display.tsx:201`; `alert-bell.tsx:229`; `automation-job.tsx:31`; `automation-transcript.tsx:71`; `chat-draft.ts:173`; `conversation-revisions.tsx:261,263`; `file-panel.tsx:65`; `file-tabs.ts:208,213,214,219`; `files.tsx:118,203`; `memory.tsx:348,360,381`; `overlays.tsx:144`; `project-workspace.ts:338`; `providers-page.tsx:67`; `rag.tsx:128,183,187`; `relay-changes.tsx:123`; `relay-files.ts:35`; `review-content.tsx:123`; `review-panel.tsx:66,81`; `search-page.tsx:380,504`; `session-info.tsx:234,237,243,255,267`; `system-manager.tsx:296-299,394`; `usage-page.tsx:105,1007,1008,1039,1040`; `vector-search-page.tsx:308,402,496,602,606,630`; `workflow-player.tsx:410`.
  - **Em dashes (`—`) as empty/null cell placeholders (noted separately, 26 sites):** `automation-history.tsx:49-50`, `automation-job.tsx:170`, `health-check.tsx:1223`, `heartbeat.tsx:124,515,525`, `usage-page.tsx` (16 cells), `vector-search-page.tsx:99,454,459,484,497`, `workflow-player.tsx:215,217`.

#### `UX-3.2.2` — Gerund Titles for Loading Displays
- **Normative Level:** `MUST` | **Verdict:** **Fail**
- **Summary:** Most loading indicators already use gerunds (`Connecting to:`, `Running health checks…`, `Loading…`, `Searching…`). Six loading titles/descriptions use non-gerund noun or imperative phrases:

| Location | Component | Current Loading Title / Label | Suggested Gerund |
| :--- | :--- | :--- | :--- |
| `src/renderer/heartbeat.tsx:466` | `HeartbeatPage` `InlineLoading` | `"Heartbeat in progress…"` | `"Running heartbeat…"` |
| `src/renderer/heartbeat.tsx:514` | `HeartbeatPage` status cell | `"In progress…"` | `"Running…"` |
| `src/renderer/heartbeat.tsx:539` | `HeartbeatPage` `ProgressBar` | `"Sweep progress"` | `"Running heartbeat sweep"` |
| `src/renderer/mcp-runtime.tsx:495` | `McpRuntimePanel` test `Modal` | `` `Test connection — ${testDialog.label}` `` (while running) | `` `Testing connection: ${testDialog.label}` `` |
| `src/renderer/vector-search-page.tsx:590` | `VectorSearchPage` notification | `"Indexing in progress"` | `"Indexing repository"` |
| `src/renderer/health-check.tsx:180` | `HealthCheckPage` progress `aria-label` | `"Health check completion"` | `"Running health checks"` |

#### `UX-3.2.3` — Date and Time Formatting (`"November 5th, 2026, 8:00 AM"` + Timezone When Needed)
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** **0 of 25** date/time formatting sites in `src/renderer/` produce `"November 5th, 2026, 8:00 AM"` (no ordinal day helper exists anywhere in the renderer). All 25 sites diverge:
  - **Abbreviated month, no ordinal, no year (`Nov 28, 08:53:41 AM` / `Nov 28, 8:00 AM`):** `automation-date.ts:8-14` (adds TZ), `health-check.tsx:216-229`, `heartbeat.tsx:123-134`, `vector-search-page.tsx:66-76` (hardcodes `"en-US"`), `file-panel.tsx:23-29`, `alerts.ts:32`.
  - **Numeric short/medium `Intl.DateTimeFormat` (`11/28/26`):** `memory.tsx:222-227`, `memories.tsx:39,46`, `logs.tsx:32-34`, `events.tsx:79-83`, `messages.tsx:29,76`, `sessions.tsx:21,75`, `configurations.tsx:38,42`, `worktrees.tsx:27,49`.
  - **Default `.toLocaleString()` (locale numeric + seconds):** `workflows.tsx:339`, `files.tsx:417`, `file-panel.tsx:58`, `search-page.tsx:453`, `rag.tsx:133`, `mcp-workspace.tsx:696`, `message-controls.tsx:23`.
  - **Time-only (omits date):** `health-check.tsx:203-214`, `workflow-player.tsx:119`, `system-manager.tsx:24-28`, `polling.tsx:30`.
  - **Truncated UTC string without user timezone:** `usage-page.tsx:843,912` (`"Time (UTC)"` -> `turn.at.slice(0, 19).replace("T", " ")`).

#### `UX-3.2.4` — Permitted Uses of ISO-8601 Datetimes
- **Normative Level:** `MAY` | **Verdict:** **Partial**
- **Compliant:** `logs.tsx:253-260` (raw literal `LogRecord` fields with `"Copy record"`) and semantic `<time dateTime={iso}>` attributes (`message-controls.tsx:22`, `health-check.tsx:343,1238`, `file-panel.tsx:77`, `search-page.tsx:453`, `workflow-player.tsx:117`).
- **Non-compliant:** `rag.tsx:187` renders raw ISO-8601 `hit.at` inline in retrieval results; `usage-page.tsx:912` renders a truncated non-literal UTC string (`YYYY-MM-DD HH:MM:SS`) in the Turns table; `health-check.tsx:992` and `heartbeat.tsx:504,510,530,757,763,892,897` put raw ISO-8601 in non-copyable native `title=` tooltips.

#### `UX-3.2.5` — `"Refresh"` Buttons Accompanied by `"Last checked: <time>"`
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** **0 of 22** Refresh / Reload / Recheck / Check controls across the application display a `"Last checked: <time>"` indicator (verified both statically and live):
  - **Health Check (`health-check.tsx:377,942,948,1016,1024,1158,1198`):** Shows `"Last completed: Nov 28, 08:53:41 AM"` (wrong phrasing and non-concise format; row/category rechecks have none).
  - **No timestamp at all (15 controls):** `usage-page.tsx:384` (`Refresh`), `vector-search-page.tsx:323` (`Refresh`), `system-manager.tsx:260,332` (`Refresh Backend Service`, `Recheck`), `automations.tsx:332` (`Refresh`), `workflows.tsx:217` (`Refresh`), `memories.tsx:198` (`Refresh memories`), `memory.tsx:111` (`Refresh`), `logs.tsx:207` (`Refresh logs`), `mcp-servers.tsx:361` (`Reload configurations`), `mcp-workspace.tsx:454` (`Reload configuration`), `mcp-recovery.tsx:277` (`Refresh recovery evidence`), `polling.tsx:126` (`Refresh`), `app-menus.tsx:111` (`Poll now`), `git-setup.tsx:50,244` (`Check again`, `Refresh setup preview`), `relay-changes.tsx:105` (`Latest changes`), `heartbeat.tsx:399,405,485,494` (`Dry run` / `Run heartbeat`).

#### `UX-3.2.6` — No Default-Visible Explanatory Text
- **Normative Level:** `MUST NOT` | **Verdict:** **Fail**
- **Summary:** While `SettingsHeader` `tip` (via screen-reader-only `ControlDescription`), `usage-page.tsx:1393` (collapsed `Accordion`), and `tactics.tsx:234` / `automation-form.tsx:376` (collapsed `<details>`) properly hide explanatory text, **19 surfaces** display explanatory paragraphs, card subtitles, or inline `helperText` visibly by default:
  - **Hub cards:** `navigation-cards.tsx:83-87`, `home-page.tsx:39,53-58`, `apps-page.tsx:5-21` (visible `<small>{card.task}</small>` beneath every card title).
  - **Pages:** `web-server.tsx:153-163` (visible `"Help"` paragraphs), `updates.tsx:37-47` (install/reconnect prose), `system-manager.tsx:336-340` (CLI instructions), `prompt-editor.tsx:312,373,433,482-489` (prompt description, merge-field `helperText`, read-only notice), `commands-page.tsx:205` (`helperText`), `automation-form.tsx:504-507` (workflow permission explanation), `memory.tsx:150-154` (off-state explanation), `automations.tsx:400` / `workflows.tsx:284-288` / `usage-page.tsx:515-516` (instructional empty states), `worker-chat.tsx:199-208,219-224`, `chat-page.tsx:551-554`, `browser-app.tsx:261-269,288-291`.
  - **Modals:** `git-setup.tsx:28-38,223-226,236-239,309-313,342-346`, `mcp-authentication.tsx:350-365,449-453,494-496`, `mcp-workspace.tsx:655-658,710-714,759-784`, `mcp-recovery.tsx:174-262`, `mcp-troubleshooting.tsx:126-153`, `mcp-runtime.tsx:346-357,458-467`, `mcp-servers.tsx:621-624,656-665`, `run-dialogs.tsx:148-151,388-390`, `app-dialogs.tsx:101`.

#### `UX-3.2.7` — Omit Implicit Object Names in Action Labels
- **Normative Level:** `SHOULD NOT` | **Verdict:** **Fail**
- **Summary:** Over **65** action labels repeat the page/section/modal's obvious subject across 24 files. Representative examples:
  - **Pages:** `"Add Provider"` on `Providers` (`providers-page.tsx:34`), `"New Assistant"` on `Custom Assistants` (`custom-agents.tsx:92`), `"New scheduled job"` / `"Create job"` / `"Edit job"` / `"Pause schedule"` on `Scheduled Jobs` (`automations.tsx:348`, `automation-form.tsx:537`, `automation-job.tsx:204-206`), `"New workflow"` / `"Workflow history"` / `"Resume workflow"` / `"Pause workflow"` / `"Stop workflow"` on `Workflows` (`workflows.tsx:201,207`, `workflow-player.tsx:418-430,592`), `"Run heartbeat"` / `"Cancel heartbeat"` on `Heartbeat` (`heartbeat.tsx:405,473,494`), `"Refresh logs"` / `"Clear logs"` / `"Retry logs"` on `Logs` (`logs.tsx:152,207,211`), `"Refresh memories"` on `Memories` (`memories.tsx:198`), `"Add server"` / `"Remove server"` / `"Disable server"` on `MCP Servers` (`mcp-servers.tsx:319,439,451`), `"New command"` on `Commands` (`commands-page.tsx:113`), `"New run configuration"` on `Configurations` (`configurations.tsx:72`), `"New agent session"` on `Sessions` (`sessions.tsx:225`), `"Index repository"` on `Repositories` tab (`vector-search-page.tsx:332`), `"Close terminal"` inside `Active Terminals` (`system-manager.tsx:408`), `"Retry search"` / `"Clear search"` on `Search` (`search-page.tsx:338,366`).
  - **Modals & sections:** `"Save filter"` / `"Apply filter"` / `"Edit filter"` / `"Delete filter"` / `"New filter"` inside `Filters` (`filter-controls.tsx:113-256`), `"Open project"` inside `Open project?` (`project-confirmation.tsx:33`), `"Open link"` inside `Open web link?` (`browser-app.tsx:371`), `"Cancel Git setup"` inside `Set up Git` (`git-setup.tsx:189`), `"Save server"` (`mcp-form.tsx:493`), `"Cancel recovery"` / `"Close recovery"` (`mcp-recovery.tsx:134,164`), `"Close report"` / `"Copy safe report"` (`mcp-troubleshooting.tsx:138,170`), `"Copy record"` inside `Log record` (`logs.tsx:275`), `"Reset transitions"` (`transition-settings.tsx:33`), `"Reset prompt"` (`episodic-memory.tsx:210`), `"Resume plan"` (`plan-panel.tsx:146`).

---

### Section 4.1 — Interaction, Keyboard Focus, and Themes

#### `UX-4.1.1` — IBM Carbon Design System Adherence
- **Normative Level:** `MUST` | **Verdict:** **Fail**
- **Summary:** While major pages use `@carbon/react` components and Carbon AI Chat web components (plus reasonable domain precedents like Monaco, xterm.js, `RelayPulse`, Tactics SVG, and accent token derivation), Code60 has widespread Carbon deviations with **no documented exception** in `KB-GOV-003` or `ARCHITECTURE.md`:

| Category | Locations | Deviation from IBM Carbon |
| :--- | :--- | :--- |
| **Global focus-ring suppression** | `src/renderer/carbon/application.scss:1498-1661`, `_accent.scss:53-58`, `base.css:304-311`, `tokens.css:195-200`, `carbon-conversation.tsx:103-113`, `files.css:503-525` | Sets `--cds-focus: transparent` and strips `outline`/`box-shadow` across `:focus`/`:focus-visible` on Carbon controls (also violates WCAG 2.4.7). |
| **Zero `<NumberInput>` usages** | 8 files (`automation-form.tsx`, `episodic-memory.tsx`, `filter-controls.tsx`, `polling.tsx`, `run-dialogs.tsx`, `table-controls.tsx`, `transition-settings.tsx`, `workflow-form.tsx`) | All numeric fields use `<TextInput type="number">` instead of Carbon `<NumberInput>`. |
| **Misused Carbon / custom form controls** | `table-settings.tsx:174-288` (`<CarbonCheckbox role="switch">` instead of `<Toggle>`); `settings-page.tsx:167-183` (`.segmented` hidden radios); `tactics.tsx:134-191` (custom search & hidden radios); `settings-page.tsx:98-103` (raw `<input type="color">`); `carbon/button.tsx:5-37` (legacy class-to-kind mapping defaulting to `lg`/`tertiary`) | Bypasses standard Carbon form primitives. |
| **Non-Carbon overlays, menus & lists** | `overlays.tsx:256-401` (custom `popover` `<Tooltips />`); `alert-bell.tsx:170-260` (custom `position: fixed` popover & raw `<button>`s); `host-picker.tsx:3,258-294` (`react-aria-components` `ListBox`); `carbon/dropdown-menu.tsx` (custom wrapper instead of `MenuButton`/`OverflowMenu`); raw `<button>` in `overlays.tsx:147`, `panel-shell.tsx:132`, `terminal-panel.tsx:417` | Replaces Carbon `Tooltip`, `Popover`, `OverflowMenu`, `MenuButton`, and `Button`. |
| **Custom banners, disclosures & pagers** | 23 legacy `.error-banner`/`.warning-banner` divs across 15 files + `.database-notice` + `.git-readiness` (instead of `InlineNotification`/`ActionableNotification`); 12 files using raw `<details>`/`<summary>` (instead of `Accordion`); custom pagers in `table-controls.tsx:17-55` & `usage-page.tsx:1067-1095` (instead of `Pagination`) | Legacy custom markup still active across pages. |
| **Non-Carbon `<Header>` & legacy CSS** | `page-tabs.tsx:109-215` (raw `<Checkbox>` controls inside Carbon `<Header>`, custom `.product-utilities` instead of `HeaderGlobalBar`/`HeaderGlobalAction`); `.settings-group` neobrutalist shadow cards (`settings.css:271-306`), `.button-group` (`base.css:427-512`), `.filter-chip` (`tables.css:237-264`), `.table-preview-frame` hardcoded `#e58a2b` dotted border (`tables.css:402-405`), `.usage-export-button` (`usage.scss:49-61`), `.health-segmented-progress` (`health-check.scss:62-95`), `.automation-service` (`system-manager.css:19-75`) | Legacy neobrutalist styles bleed into active views. |

#### `UX-4.1.2` — Context-Sized Text and Numerical Inputs (Not 100% Width by Default)
- **Normative Level:** `SHOULD` / `SHOULD NOT` | **Verdict:** **Fail**
- **Summary:** `src/renderer/carbon/fields.tsx:7-21` passes through to Carbon's `inline-size: 100%` default with no field-length sizing tokens, and 5 legacy stylesheets (`overlays.css:211`, `editors.css:91`, `workflows.css:41`, `tables.css:582`, `settings.css:327`) explicitly enforce `width: 100%`. Only 4 sites properly constrain numeric/short inputs (`episodic-memory.tsx:219` `140px`, `polling.tsx:170,291` `160px`, `transition-settings.tsx:92` `112px`, `vector-search-page.tsx:530-550` proportional grid). Worst mismatches:

| Location | Field | Expected Length | Rendered Width |
| :--- | :--- | :--- | :--- |
| `src/renderer/automation-form.tsx:256,273,366,473,485` | `Every (minutes)`, `Time` (`HH:MM`), `Turn timeout`, `Repairs per worker` (0–30), `Fresh-session retries` (0–30) | 2–8 chars | `100%` of `46rem` (**`736px`**) |
| `src/renderer/browser-app.tsx:271-280` | `Pairing code` (`maxLength={7}`, e.g. `123-456`) | 7 chars | `100%` of `.browser-pairing` (**`~576px`**) |
| `src/renderer/mcp-authentication.tsx:454-463` | `Secret` (`type="password"`) | ~40–80 chars | `100%` of `.mcp-workspace` (**`>900px`** on `1440px` desktop) |
| `src/renderer/commands-page.tsx:202-208` | `Title`, `Name`, `Description` | 15–64 chars | `100%` of `40rem` (**`640px`**, verified live) |
| `src/renderer/run-dialogs.tsx:174,287,358,372-386` | `Parallel copies` (1–32), `Base revision`, `Turn timeout`, `Configuration name` | 2–30 chars | `100%` / `50%` of modal width |
| `src/renderer/mcp-form.tsx:150-196,323-378,411-472` | `Server ID`, `Label`, `Command`, `Prefix` (`"Bearer "`), `Client ID` | 4–64 chars | `100%` of wide form/modal |
| `src/renderer/git-setup.tsx:325-340` | `Git author name`, `Git author email` | 20–40 chars | Broken CSS selector (`overlays.css:653` targets `label`, but inputs are wrapped in `div`) -> `100%` |
| `src/renderer/automation-form.tsx:201,281,359`, `custom-agents.tsx:218`, `filter-controls.tsx:271,360`, `host-picker.tsx:226,321`, `table-controls.tsx:151`, `workflow-form.tsx:187,239,249`, `workflow-task-editor.tsx:40`, `rag.tsx:160` | Names, branch/TZ inputs, numeric filter values, retries | 2–40 chars | `100%` of container/column width |

#### `UX-4.1.3` — No Large Actions Auto-Triggered Simply by Loading a Page
- **Normative Level:** `SHOULD NOT` / `SHOULD` | **Verdict:** **Fail**
- **Summary:** Most pages (Heartbeat, Usage, Vector Search, Retrieval Tests, Search, MCP Servers, Providers, Custom Assistants, Updates, Logs, Memories) correctly perform lightweight cached/paginated reads on mount. **Four flows** trigger heavy multi-action work solely on navigation:

| Severity | Location | Page / Flow | Auto-Triggered Work on Navigation |
| :--- | :--- | :--- | :--- |
| **High** | `src/renderer/health-check.tsx:716-729` -> `src/application/health-check.ts:653-668` | **Health Check** | Automatically executes `run` across **17 of 18 checks** (spawns `git`, probes all provider CLIs, inspects OS scheduler, scans disk volumes & directory sizes, checks ONNX/permissions/keyring, fires toast) instead of reading cached `{ action: "snapshot" }`. Confirmed live (`4` spinners, `7` operation calls, completion toast on page open). |
| **High** | `src/renderer/desktop-visibility.ts:18` -> `src/application/poller.ts:120-127`, `worktrees.tsx:93-97` | **Worktrees** | Setting `worktrees: true` visibility immediately triggers Git worktree enumeration plus recursive disk-size calculation on every visit. |
| **High** | `src/renderer/project-workspace.ts:215-235` -> `transcripts.tsx:140-142` | **All non-chat, non-home, non-search pages** | Navigating to table/utility pages (`messages`, `events`, `episodic-memory`, `sessions`, `logs`, etc.) activates `useTranscripts` across **all** historical project & relay runs (4 concurrent `events` fetches in flight). |
| **Medium** | `src/renderer/system-manager.tsx:70-154` | **System Manager** | Immediately invokes OS scheduler status probe (`schedulerControl`) on mount and polls every 2s while active (confirmed live: `1` immediate spinner). |

#### `UX-4.1.4` — No Tags/Pills for Entity Attributes or Metadata (Use Card with Labeled Fields)
- **Normative Level:** `MUST NOT` / `SHOULD` | **Verdict:** **Fail**
- **Summary:** **29 of 36** Carbon `<Tag>` instances (across 7 pages) plus **3 custom pill/badge patterns** (`MemoryInspector` `.memory-tag`, `PromptEditorPage` `.prompt-editor-id-badge`, and `McpBadge`) display entity attributes or metadata as tag pills rather than a card with clearly labeled key-value fields. (Status-column tags in `vector-search-page.tsx:397`, `automation-job.tsx:166,175`, `mcp-servers.tsx:346`, `usage-page.tsx:926`, `heartbeat.tsx:780`, count pills like `health-check.tsx:482` / `alert-bell.tsx:68`, and interactive `.filter-chip` in `filter-controls.tsx:96` are excluded as non-metadata status/count/filter UI.)

| Location | Page / Component | Tag/Pill Metadata Rendered | Count |
| :--- | :--- | :--- | :---: |
| `src/renderer/prompt-editor.tsx:284-307,495-497` | **Internal Prompts** (`PromptEditorPage`) | `.prompt-editor-meta` pill row (`selected.id` `CodeSnippet`, `Editable`/`Read-only`, `selected.scope`, `Source: ...`, `Unsaved changes`) + read-only `{{field}}` `<Tag>` list | 6 patterns |
| `src/renderer/health-check.tsx:430-435,475-477,530-557,1226-1231` | **Health Check** (`EnvironmentSection` & Checks table) | `arch`, `cpuCores`, `interfaceName`, `Gateway v...`, `installMode`, `Node`, `ACP`, `MCP`, `Schema` metadata pills + `Active probe`/`Passive` mode `<Tag>`s (18 live tags) | 10 patterns |
| `src/renderer/heartbeat.tsx:442-459,563-565,720-730,877-883` | **Heartbeat** (`HeartbeatPage`) | Trigger source, `Dry run`, auto-fixed count, `Low-disk pause active`, finding/action `area`, `Report only`, history trigger/`Dry run` (10 live tags) | 9 patterns |
| `src/renderer/memory.tsx:297-306` (`memory.css:24-50`) | **Memory Inspector** (`MemoryInspector`) | `<ul aria-label="Memory attributes">` rendering 6 custom `.memory-tag` pills (`state`, `type`, `scope`, `evidence`, `Correction`, `Pinned`) | 6 custom pills |
| `src/renderer/vector-search-page.tsx:621-627` | **Vector Search** (Search hit card) | `hit.language` and `Lexical` `<Tag>` pills in `.vector-search-hit-tags` | 2 patterns |
| `src/renderer/workflows.tsx:326-328` & `workflow-player.tsx:406-408` | **Workflows** (Table & Player) | `Scheduled` origin `<Tag>` inline beside name / in status header | 2 patterns |
| `src/renderer/automation-job.tsx:161-163` | **Scheduled Jobs** (Jobs table) | `Workflow` / `Prompt` job type `<Tag>` | 1 pattern |
| `src/renderer/mcp-badge.tsx:11` (`chat-message.tsx:85`) | **Chat Message** (`McpBadge`) | Bordered `"MCP"` protocol metadata badge | 1 custom badge |

---

### Section 4.2 — Tooltips

#### `UX-4.2.1` — Non-Interactive Tooltip Content Only (`Toggletip` for Interactive Disclosures)
- **Normative Level:** `MUST` / `MUST NOT` | **Verdict:** **Pass**
- **Summary:** Zero `<Tooltip>`, `<DefinitionTooltip>`, or `<Toggletip>` usages exist. The custom `Tooltips` engine (`src/renderer/overlays.tsx:396-399`) renders only `<span>{tip.text}</span>` and optional `<kbd>{tip.keys}</kbd>` with `pointer-events: none`, and all Carbon implicit tooltips and native `title=` attributes contain plain strings only.

#### `UX-4.2.2` — Supplemental Only (No Essential Instructions, Errors, or Blockers Hidden in Tooltips)
- **Normative Level:** `MUST` / `MUST NOT` | **Verdict:** **Fail**
- **Summary:** **9 distinct patterns** hide mandatory workflow prerequisites, disabled reasons, high-impact security scope warnings, or keyboard instructions solely inside `title=` or `data-tooltip` (frequently on `disabled` controls that keyboard/touch users cannot hover):

| Location | Component | Essential Information Hidden Only in Tooltip |
| :--- | :--- | :--- |
| `src/renderer/file-panel.tsx:313-314` (`terminal-source.ts:36,53,88`) | File Panel | Disabled terminal prerequisites/errors (`"Open a project to start a terminal."`, `"This agent's worktree was deleted."`) |
| `src/renderer/providers-page.tsx:30-31` (`provider-management.ts:41-49`) | Providers | Disabled `Add Provider` blockers (`"Finish or cancel provider setup first"`, `"All supported providers are connected"`, etc.) |
| `src/renderer/table-settings.tsx:166-172` | Table Settings | Column visibility prerequisites (`"Enable Inline charts to show this column"`, `"Keep at least one column visible"`) |
| `src/renderer/navigation-cards.tsx:52,69-75` (`home-page.tsx:42,61-63`, `navigation-tree.ts:56`) | Hub Cards | Disabled destination blockers (`"Connect to a database first"`, `"Relay is unavailable"`) |
| `src/renderer/anchored-menu.tsx:134` (`provider-menu.tsx:58,64`, `content-page-header.tsx:127`, `app-menus.tsx:65-150`) | Context & Header Menus | Disabled menu-item prerequisites (`"Set another provider as primary first"`, `"Connect and verify this provider first"`, etc.) |
| `src/renderer/page-tabs.tsx:150-154` | App Header (`auto-approve`) | High-impact scope warning (`"Auto-approve permission requests across all orchestration chats and their workers"`) hidden behind `"auto-approve"` checkbox `title` |
| `src/renderer/session-info.tsx:128,267,303` | Chat Composer | Disabled Model/Harness mode reasons (`"... · Available after this turn"`, `"... · Not advertised by this connector"`) |
| `src/renderer/panel-shell.tsx:137,174` | Right Side Panel | Keyboard workflow instructions (`Left/Right arrows`, `Delete to close; Alt+Left/Right to reorder`) |
| `src/renderer/workflow-player.tsx:247` | Workflow Player | Supports disabled `reason` via `title={reason ?? label}` |

#### `UX-4.2.3` — Icon-Button Tooltips Brief (1–2 Words Naming the Action)
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** While 10 icon buttons use concise 1–2 word tooltips (`Back`, `Forward`, `Up`, `New chat`, `Remove tactic`, `Restart terminal`, `Previous page`, `Next page`), **18 icon-button sites** produce 3–7+ word tooltips (often embedding full entity names or paths):
  - `modal.tsx:150` (`Close ${title}` across every modal, e.g. `"Close Select run configuration"`), `agent-setup.tsx:400`, `run-dialogs.tsx:263`, `table-settings.tsx:124`
  - `content-page-header.tsx:119` / `carbon/dropdown-menu.tsx:40-42` (`${title} actions`, 3–4 words for multi-word pages)
  - `health-check.tsx:1280-1283` (`Ask Chat about ${check.title}`), `1291-1294` (`Open ${check.deepLink.label}`)
  - `automation-job.tsx:196-199` (`Actions for ${job.name}`), `carbon-chat-history.tsx:107` (`Actions for ${item.rawLabel}`), `carbon-chat-history.tsx:138` (`"Close chat history"`), `chat-workspace.tsx:209-211` (`"Open chat history"`)
  - `alert-bell.tsx:51,57-59` (`"Alerts (N unread)"`), `236-238` (`Actions for "${alert.title}"`)
  - `provider-menu.tsx:34-35` (`More actions for ${name}`), `custom-agents.tsx:101-102` (`More actions for ${a.name}`)
  - `files.tsx:181-184` (`"File Explorer settings"`), `panel-shell.tsx:101-103` (`Toggle/Open/Close ${name} panel`), `231-233` (`"Close current tab"` / `Close ${selected.title}`)
  - `project-dialog.tsx:79-81` (`Remove ${pathLabel} from history`), `message-controls.tsx:81-83` (`"Copy original message"` / `"Retry Copy original message"`), `filter-controls.tsx:82-84` (`Filters: ${activeName}`)

#### `UX-4.2.4` — No Tooltips Repeating Visible Control Labels
- **Normative Level:** `MUST NOT` | **Verdict:** **Fail**
- **Direct Violations (6 control groups, ~27+ rendered controls):**
  - `src/renderer/page-tabs.tsx:513` (`title={label}` on all ~22 sidebar navigation tabs that already display `label`)
  - `src/renderer/page-tabs.tsx:549` (`title="Chat"` on the `"Chat"` sidebar tab)
  - `src/renderer/sidebar-footer-actions.tsx:20` (`title="Workspace setup"` on `"Workspace setup"` button)
  - `src/renderer/sidebar-footer-actions.tsx:30` (`title="Select or create database"` on `"Select or create database"` button)
  - `src/renderer/files.tsx:346` (`title={item.getItemName()}` unconditionally on every file tree item)
  - `src/renderer/overlays.tsx:157` (`title={unavailableReason}` on disabled Command Palette options that already display `unavailableReason` inline at `:178`)
- **Related Defect — Dual Overlapping Tooltips on 16 `.icon-button` Controls:** Because `Tooltips` (`overlays.tsx:285`) binds to `.icon-button[aria-label]`, setting HTML `title=` on the same `.icon-button` triggers **both** the custom popover and the native browser tooltip (4 with conflicting text: `alert-bell.tsx:236-238`, `data-table.tsx:423-427`, `panel-shell.tsx:101-103,231-233`; plus 12 identical pairs across `message-controls.tsx`, `workflow-player.tsx`, `files.tsx`, `host-picker.tsx`, `page-tabs.tsx`, `terminal-panel.tsx`, `project-dialog.tsx`, `dropdown-menu.tsx`, `chat-workspace.tsx`).

#### `UX-4.2.5` — 400 ms Tooltip Display Delay
- **Normative Level:** `SHOULD` | **Verdict:** **Fail**
- **Summary:** **Zero tooltips** across Code60 use a 400 ms delay:
  - Custom `Tooltips` (`src/renderer/overlays.tsx:310`): **`500 ms`** cold hover delay (`setTimeout(reveal, 500)`), **`0 ms`** warm-return bypass within `300 ms` (`:309`), and `requestAnimationFrame` (~16 ms) on `focusin` (`:302-308`).
  - Carbon React & Web Component implicit icon tooltips (`modal.tsx:150`, `health-check.tsx:1280-1308`, `automation-job.tsx:196`, `carbon-chat-history.tsx:107,138,142`): **`100 ms`** Carbon default (`enterDelayMs` never set).
  - Native HTML `title="..."` (~40+ elements across 25 files): uncontrollable OS/browser default (~500–1000 ms).

---

## 5. Surface-by-Surface Compliance Matrix

Covers all **34 pages** (`src/contracts/navigation.ts:32-347`), **7 settings sections** (`src/contracts/navigation.ts:349-357`), **Splash / Onboarding**, and **Global Chrome & Dialogs**.

### 5.1 Primary, Hub, and Core Workspace Pages (12)

| Surface (`id`) | Primary Source | In Sidebar? | Violated / Partial `UX-*` Rules |
| :--- | :--- | :---: | :--- |
| **Chat** (`chat`) | `chat-workspace.tsx`, `chat-page.tsx`, `worker-chat.tsx` | Yes | `1.1.2` (narrow gutter `auto` & short composer), `2.1.1`, `3.2.1`, `3.2.3`, `3.2.6`, `4.1.1`, `4.1.4` (`McpBadge`), `4.2.2`, `4.2.3`, `4.2.4` (dual icon tooltips), `4.2.5` |
| **Files** (`files`, chat alias) | `files.tsx`, `file-panel.tsx`, `panel-shell.tsx` | **No** | `1.1.2` (`.file-panel-empty`), `1.2.2`, `3.2.1`, `3.2.3`, `4.1.1`, `4.2.2`, `4.2.3`, `4.2.4`, `4.2.5` |
| **Home** (`home`) | `home-page.tsx`, `navigation-cards.tsx` | **No** | `1.1.1` (`100px`), `1.2.2`, `1.2.3`, `1.2.4`, `3.2.6`, `4.2.2`, `4.2.5` |
| **Assistants** (`assistants`) | `home-page.tsx` | **No** | `1.1.1` (`100px`), `1.2.2`, `3.2.6`, `4.2.2`, `4.2.5` |
| **Apps** (`apps`) | `apps-page.tsx` | **No** | `1.1.1` (`100px`), `1.2.2`, `3.2.6`, `4.2.2`, `4.2.5` |
| **Settings (hub)** (`settings`) | `settings-home-page.tsx` | **No** | `1.1.1` (`100px`), `1.2.2`, `4.2.2`, `4.2.5` |
| **Data Viewer** (`tables`) | `app-pages.tsx:243`, `navigation-home-page.tsx` | **No** | `1.1.1` (`100px`), `1.2.2`, `4.2.2`, `4.2.5` |
| **Advanced** (`advanced`) | `app-pages.tsx:244`, `navigation-home-page.tsx` | **No** | `1.1.1` (`100px`), `1.2.2`, `4.2.2`, `4.2.5` |
| **Experiments (hub)** (`experiments`) | `app-pages.tsx:245`, `navigation-home-page.tsx` | **No** | `1.1.1` (`100px`), `1.2.2`, `4.2.2`, `4.2.5` |
| **Contributor Tools** (`contributor-tools`) | `app-pages.tsx:593-600` | **No** | `1.1.1` (`100px`), `1.2.2` |
| **Providers** (`providers`) | `providers-page.tsx`, `provider-menu.tsx` | Yes | `1.1.1` (`100px`), `1.2.3`, `1.2.4`, `1.3.2`, `1.3.5`, `3.2.1`, `3.2.7`, `4.2.2`, `4.2.3`, `4.2.5` |
| **Search** (`search`) | `search-page.tsx` | **No** | `1.1.1` (`100px`), `1.1.2` (`.search-source-detail pre`), `1.2.2`, `1.2.3`, `1.2.4`, `3.2.1`, `3.2.3`, `3.2.7`, `4.1.1`, `4.2.5` |

### 5.2 Application & Feature Pages (14)

| Surface (`id`) | Primary Source | In Sidebar? | Violated / Partial `UX-*` Rules |
| :--- | :--- | :---: | :--- |
| **Scheduled Jobs** (`automations`) | `automations.tsx`, `automation-form.tsx`, `automation-job.tsx`, `automation-history.tsx` | Yes | `1.1.1` (`100px`), `1.1.2`, `1.2.1`, `1.2.5` (form `<h1>`), `1.3.1`–`1.3.3`, `3.2.1`, `3.2.3`, `3.2.5`, `3.2.6`, `3.2.7`, `4.1.1`, `4.1.2`, `4.1.4`, `4.2.3`, `4.2.5` |
| **Workflows** (`workflows`) | `workflows.tsx`, `workflow-form.tsx`, `workflow-player.tsx`, `workflow-task-editor.tsx` | Yes | `1.1.1` (`100px`), `1.1.2`, `1.2.1`, `1.2.5` (`"New workflow"`), `1.3.1`–`1.3.3`, `3.2.1`, `3.2.3`, `3.2.5`, `3.2.6`, `3.2.7`, `4.1.1`, `4.1.2`, `4.1.4`, `4.2.2`, `4.2.4` (dual tooltips), `4.2.5` |
| **MCP Servers** (`mcp-servers`) | `mcp-workspace.tsx`, `mcp-servers.tsx`, `mcp-form.tsx`, `mcp-runtime.tsx`, `mcp-authentication.tsx`, `mcp-recovery.tsx`, `mcp-troubleshooting.tsx` | Yes (dup) | `1.1.1` (`100px`), `1.1.2`, `1.2.2` (duplicated), `1.3.1`–`1.3.3`, `1.3.5`–`1.3.7`, `3.2.1`, `3.2.2` (`Test connection`), `3.2.3`, `3.2.5`, `3.2.6`, `3.2.7`, `4.1.1`, `4.1.2` (`>900px` secret), `4.2.3`, `4.2.5` |
| **Vector Search** (`vector-search`) | `vector-search-page.tsx` | Yes | `1.1.1` (`100px`), `1.2.1`, `1.3.2`, `1.3.6`, `3.2.1`, `3.2.2`, `3.2.3`, `3.2.5`, `3.2.7`, `4.1.4`, `4.2.5` |
| **Commands** (`commands`) | `commands-page.tsx` | Yes | `1.1.1` (`116px` header), `1.2.3`, `1.2.4`, `1.3.1`–`1.3.4`, `3.2.6`, `3.2.7`, `4.1.2` (`640px`), `4.1.3` (workspace transcripts) |
| **Internal Prompts** (`prompts`) | `prompt-editor.tsx` | Yes | `1.1.1` (`100px` / `116px` banner), `1.3.1`–`1.3.4`, `3.2.6`, `4.1.1`, `4.1.3` (workspace transcripts), `4.1.4` (canonical anti-pattern), `4.2.5` |
| **Custom Assistants** (`custom-agents`) | `custom-agents.tsx` | Yes | `1.1.1` (`100px`), `1.3.1`, `1.3.2`, `1.3.5`, `1.3.7`, `3.2.7`, `4.1.1`, `4.1.2`, `4.2.3`, `4.2.5` |
| **Health Check** (`health-check`) | `health-check.tsx`, `src/contracts/health-check.ts` | Yes | `1.1.1` (`100px`), `1.2.1`, `1.2.3`, `1.2.4`, `1.3.1`–`1.3.4`, `1.3.6`, `1.3.7`, `3.2.2`, `3.2.3`, `3.2.4`, `3.2.5`, `3.2.7`, `4.1.1`, `4.1.3` (**17 auto-checks**), `4.1.4` (`18` live tags), `4.2.3`, `4.2.5` |
| **Heartbeat** (`heartbeat`) | `heartbeat.tsx`, `src/contracts/heartbeat.ts` | Yes | `1.1.1` (`100px`), `1.2.3`, `1.2.4`, `1.3.1`–`1.3.4`, `3.2.1`, `3.2.2` (3 non-gerunds), `3.2.3`, `3.2.4`, `3.2.5`, `3.2.7`, `4.1.4` (`10` live tags), `4.2.3`, `4.2.5` |
| **System Manager** (`system-manager`) | `system-manager.tsx` | Yes | `1.1.1` (`100px`), `1.3.1`, `1.3.5` (`Close terminal`), `1.3.7`, `3.2.1`, `3.2.3`, `3.2.5`, `3.2.6`, `3.2.7`, `4.1.1`, `4.1.3` (immediate OS service probe), `4.2.3`, `4.2.5` |
| **Usage** (`usage`) | `usage-page.tsx` | Yes | `1.1.1` (`100px`), `1.2.1`, `1.3.1`, `1.3.5`, `1.3.7`, `3.2.1`, `3.2.3`, `3.2.4`, `3.2.5`, `3.2.6`, `3.2.7`, `4.1.1`, `4.2.3`, `4.2.5` |
| **Memory Tester** (`episodic-memory`) | `episodic-memory.tsx` | Yes | `1.1.1` (`100px`), `1.3.1`, `1.3.5`, `1.3.7`, `3.2.7`, `4.1.1`, `4.1.3` (workspace transcripts), `4.2.3`, `4.2.5` |
| **Retrieval Tests** (`rag`) | `rag.tsx` | Yes | `1.1.1` (`100px`), `1.2.1`, `1.3.1`, `1.3.5`, `3.2.1`, `3.2.3`, `3.2.4` (raw `hit.at`), `4.1.2`, `4.2.3`, `4.2.5` |
| **Web Server (Beta)** (`web-server`) | `web-server.tsx` | Yes | `1.1.1` (`100px`), `3.2.6`, `3.2.7`, `4.1.1` (`.settings-group`) |

### 5.3 Data Viewer Table Pages (8)

| Surface (`id`) | Primary Source | In Sidebar? | Violated / Partial `UX-*` Rules |
| :--- | :--- | :---: | :--- |
| **Sessions** (`sessions`) | `sessions.tsx`, `app-pages.tsx:653-740`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars/banners), `1.2.1`, `1.2.2`, `1.3.1`, `1.3.2`, `1.3.5`, `1.3.6` (row action in `pageActions`), `3.2.3`, `3.2.7`, `4.1.1`, `4.1.3` (workspace transcripts), `4.2.3`–`4.2.5` |
| **Configurations** (`configurations`) | `configurations.tsx`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars/banners), `1.2.1`, `1.2.2`, `1.3.2`, `1.3.5`, `1.3.6`, `3.2.3`, `3.2.7`, `4.1.1`, `4.1.3`, `4.2.4`, `4.2.5` |
| **Memories** (`memories`) | `memories.tsx`, `memory.tsx`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars/inspector), `1.2.1`, `1.2.2`, `1.3.1`, `1.3.6`, `1.3.7`, `3.2.3`, `3.2.5`, `3.2.7`, `4.1.1`, `4.1.4` (`.memory-tag`), `4.2.3`–`4.2.5` |
| **Messages** (`messages`) | `messages.tsx`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars/pager), `1.2.1`, `1.2.2`, `1.3.6`, `3.2.3`, `4.1.1`, `4.1.3` (workspace transcripts), `4.2.4`, `4.2.5` |
| **Events** (`events`) | `events.tsx`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars/pager), `1.2.1` (`Status / outcome`), `1.2.2`, `1.3.6`, `3.2.3`, `4.1.1`, `4.1.3` (workspace transcripts), `4.2.4`, `4.2.5` |
| **Logs** (`logs`) | `logs.tsx`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars/pager), `1.2.1`, `1.2.2`, `1.3.1`, `1.3.5`–`1.3.7`, `3.2.3`, `3.2.5`, `3.2.7`, `4.1.1`, `4.1.3`, `4.2.3`–`4.2.5` |
| **Worktrees** (`worktrees`) | `worktrees.tsx`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars), `1.2.1`, `1.2.2`, `1.3.6`, `3.2.3`, `4.1.1`, `4.1.3` (**auto worktree + disk-size scan**), `4.2.4`, `4.2.5` |
| **Polling (monitor)** (`polling`) | `polling.tsx`, `data-table.tsx` | **No** | `1.1.1` (`116px` bars), `1.2.1` (`Active and idle`), `1.2.2`, `1.3.6`, `3.2.3`, `3.2.5`, `4.1.1`, `4.1.3`, `4.2.4`, `4.2.5` |

### 5.4 Settings Sections (7)

| Settings Section (`id`) | Primary Source | In Sidebar? | Violated / Partial `UX-*` Rules |
| :--- | :--- | :---: | :--- |
| **About** (`about`) | `about-section.tsx` | Yes (`Manage`) | `1.1.1` (`100px`), `1.2.3`, `1.3.1`, `4.2.3`, `4.2.5` |
| **Appearance** (`appearance`) | `settings-page.tsx`, `transition-settings.tsx` | Yes (`Personalize`) | `1.1.1` (`100px`), `3.2.7`, `4.1.1` (raw `<input type="color">`, `.settings-group`, `<TextInput type="number">`) |
| **Memory** (`memory`) | `memory.tsx` | Yes (`Context`) | `1.1.1` (`100px` / `116px` inspector), `1.3.1`, `1.3.4` (filled danger `Forget`), `1.3.7`, `3.2.1`, `3.2.3`, `3.2.5`, `3.2.6`, `3.2.7`, `4.1.1`, `4.1.4` (6 `.memory-tag` pills), `4.2.3`, `4.2.5` |
| **Polling** (`polling-settings`) | `polling.tsx` | Yes (`Manage`) | `1.1.1` (`100px`), `1.2.3`, `1.2.4`, `1.3.1`, `1.3.4`, `1.3.5` (top destructive, no confirmation), `1.3.7` (nav switch in menu), `3.2.5`, `3.2.7`, `4.1.1` |
| **Table Defaults** (`table-defaults`) | `settings-page.tsx`, `table-settings.tsx` | Yes (`Personalize`) | `1.1.1` (`100px`), `1.1.2` (`.table-preview-grid`), `1.2.1`, `4.1.1` (`.segmented`, `<Checkbox role="switch">`, dotted `#e58a2b`), `4.2.2`, `4.2.5` |
| **Text** (`text`) | `text-settings.tsx` | Yes (`Personalize`) | `1.1.1` (`100px`), `4.1.1` (focus suppression) |
| **Updates** (`updates`) | `updates.tsx` | Yes (`Manage`) | `1.1.1` (`100px`), `1.2.1` (`Reconnect and recover`), `3.2.6`, `4.1.1` |

### 5.5 Splash, Onboarding, Global Chrome, and Dialogs

| Surface | Primary Source | Violated / Partial `UX-*` Rules |
| :--- | :--- | :--- |
| **Global Top Header & Sidebar** | `page-tabs.tsx`, `alert-bell.tsx`, `sidebar-footer-actions.tsx` | `1.1.2` (sidebar & alert list), `1.2.2`–`1.2.4`, `2.1.1`, `3.2.1`, `4.1.1`, `4.2.2` (`auto-approve`), `4.2.3`, `4.2.4` (all ~22 sidebar tabs + footer buttons + dual tooltips), `4.2.5` |
| **Command Palette & Global Overlays** | `overlays.tsx`, `modal.tsx`, `anchored-menu.tsx`, `database-notice.tsx` | `1.1.2` (all modals & palette), `1.2.3`, `1.3.5` (no `MenuItemDivider`), `3.2.1` (`·`), `4.1.1`, `4.2.2`, `4.2.3` (`Close ${title}`), `4.2.4`, `4.2.5` (`500ms` / `100ms`) |
| **Browser Pairing / Take Control** | `browser-app.tsx` | `1.2.5` (3 sentence-case `<h1>`s), `3.2.6`, `3.2.7`, `4.1.2` (`~576px` 7-char pairing code) |
| **Splash & Provider Setup Modal** | `splash.tsx`, `agent-setup.tsx` | `1.1.2` (modal content), `4.1.1` (`.error-banner`, `.button-group`), `4.2.3`, `4.2.5` *(gerund titles & clean setup body already compliant)* |
| **Workspace, Project, Run & Git Dialogs** | `app-dialogs.tsx`, `workspace-dialogs.tsx`, `project-dialog.tsx`, `project-confirmation.tsx`, `run-dialogs.tsx`, `host-picker.tsx`, `git-setup.tsx`, `filter-controls.tsx`, `table-controls.tsx` | `1.1.2` (modal & host picker listbox), `1.2.1`, `3.2.5`, `3.2.6`, `3.2.7`, `4.1.1` (`react-aria` ListBox, `<details>`, `<TextInput type="number">`), `4.1.2`, `4.2.3`–`4.2.5` |

---

## 6. Prioritized Remediation Roadmap (No Fixes Applied Yet)

### Wave 1 — Shared Primitives & Cross-Cutting Infrastructure (Highest Leverage)
1. **Tooltip System (`UX-4.2.3`, `UX-4.2.4`, `UX-4.2.5`):**
   - Set `Tooltips` cold delay to `400 ms` in `src/renderer/overlays.tsx:310` and pass `enterDelayMs={400}` to all Carbon icon buttons/modals/chat history triggers.
   - Remove redundant `title=` attributes from sidebar tabs (`page-tabs.tsx:513,549`), sidebar footer buttons (`sidebar-footer-actions.tsx:20,30`), file-tree rows (`files.tsx:346`), disabled palette rows (`overlays.tsx:157`), and all 16 `.icon-button` controls with dual tooltips.
   - Standardize shared icon-button labels (`Close`, `Actions`, `Settings`, `Filters`).
2. **Page Header & Actions Architecture (`UX-1.3.1`–`UX-1.3.7`):**
   - Upgrade `ContentPageHeader` to support Carbon `PageHeader` layout: far-right primary CTA slot, `"Actions"` `MenuButton` to its left, `actionBarItems` slot for Refresh/utilities, narrow-viewport collapse, and `MenuItemDivider` separating bottom `kind="danger"` items in `AnchoredMenu`.
   - Move Refresh/view/navigation items out of header `"Actions"` across the 10 affected pages, and add confirmation modals for `Reset polling defaults`, `Stop leftover agent`, `Disconnect`, and `Close terminal`.
3. **Date/Time & `"Last checked"` Primitives (`UX-3.2.3`, `UX-3.2.4`, `UX-3.2.5`):**
   - Introduce a canonical `formatDateTime(value, { showTimeZone })` utility outputting `"November 5th, 2026, 8:00 AM"` (+ timezone abbreviation when needed) and replace all 25 ad-hoc formatters + raw ISO displays (`rag.tsx:187`, `usage-page.tsx:912`).
   - Introduce a `RefreshAction` helper rendering `"Last checked: <concise time>"` alongside every Refresh/Recheck/Reload control.
4. **Global Layout & Scrollbar Stability (`UX-1.1.1`, `UX-1.1.2`):**
   - Change `100px` -> `96px` (`6rem`) in `src/renderer/carbon/application.scss:635-641` and remove redundant `var(--page-padding)` offsets on table bars, banners, and `.memory-inspector`.
   - Add `scrollbar-gutter: stable` to all 16 missing vertical scroll containers (sidebar, modals, Command Palette, Alert Bell, Host Picker, Scheduled Jobs, MCP Servers, Workflows, narrow Chat).
5. **Prose Punctuation Sweep (`UX-3.2.1`):**
   - Remove all em dashes (`—`) and middle dots (`·`) from user-visible prose, modal titles, metadata separators, and tooltips across the 24 affected files.

### Wave 2 — Remaining `MUST` / `MUST NOT` Violations
1. **Entity Metadata Cards (`UX-4.1.4`):** Replace `<Tag>` / `.memory-tag` attribute rows with Carbon `Tile` labeled key-value cards in `prompt-editor.tsx`, `health-check.tsx`, `heartbeat.tsx`, `memory.tsx`, `vector-search-page.tsx`, `workflows.tsx`, `workflow-player.tsx`, `automation-job.tsx`, and `mcp-badge.tsx`.
2. **Default Explanatory Text (`UX-3.2.6`):** Move default explanatory copy behind `Toggletip`/`Tooltip` or collapsed documentation disclosures on Hub cards, Web Server Beta, Updates, System Manager, Prompt Editor, Commands, Automation Form, Memory, Git Setup, and MCP modals.
3. **IBM Carbon Alignment (`UX-4.1.1`):** Re-enable Carbon focus rings (or document an explicit exception in `KB-GOV-003`), adopt `<NumberInput>`, `<Toggle>`, `<InlineNotification>`, `<Accordion>`, `<Pagination>`, and `<OverflowMenu>` / `TableBatchActions` in `DataTable`, and remove leaking neobrutalist styles.
4. **Essential Tooltip Information (`UX-4.2.2`):** Surface disabled prerequisites, `auto-approve` global-scope warning, and keyboard instructions inline or via dialogs/toggletips rather than solely in tooltips.
5. **Loading Display Gerunds (`UX-3.2.2`):** Update the 6 non-gerund loading titles/descriptions in `heartbeat.tsx`, `mcp-runtime.tsx`, `vector-search-page.tsx`, and `health-check.tsx`.
6. **Hybrid List Ordering (`UX-1.2.4`):** Move conceptual items to the top (alphanumeric below) and add ordering rationale comments in `page-tabs.tsx`, `commands-page.tsx`, `home-page.tsx`, `providers-page.tsx`, `health-check.ts`, `heartbeat.ts`, and `search-page.tsx`.

### Wave 3 — `SHOULD` / `SHOULD NOT` Polish
1. **Navigation IA & Title Case (`UX-1.2.1`, `UX-1.2.2`, `UX-1.2.3`, `UX-1.2.5`):** Expose missing pages in the left sidebar under existing categories (e.g., Data Viewer/tables, Search, Home), remove the duplicate `MCP Servers` entry, split compound `&`/`/` headings, sort remaining vertical lists, and title-case the 6 sentence-case `<h1>` titles.
2. **Page-Load Auto-Triggers (`UX-4.1.3`):** Switch `HealthCheckPage` to read `{ action: "snapshot" }` on mount (explicit click to run passive/all checks), gate Worktree disk-size scans, and scope historical transcript hydration to pages that explicitly request it.
3. **Input Width Sizing (`UX-4.1.2`):** Add field-width variants (`xs`/`sm`/`md`/`lg`) to `CarbonTextInput` / `NumberInput` so 2-digit counts, `HH:MM` times, 7-char pairing codes, and short identifiers size to real-world content lengths.
4. **Chat Inline Feedback (`UX-2.1.1`):** Move chat/worker failure banners, history-saving warnings, Git/Undo/tactic requirements, and chat action errors into inline transcript messages.
5. **Action Label Conciseness (`UX-3.2.7`):** Trim redundant context nouns from action labels across pages and modals (`Add Provider` -> `Add`, `Refresh logs` -> `Refresh`, `New workflow` -> `New`, etc.).
