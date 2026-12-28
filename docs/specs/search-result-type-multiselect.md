# S-001: Search result types in one multi-select dropdown

- Status: approved 2026-12-27
- Task: s-001-search-page-one-multi-select-dropd-9a4dee
- Risk: medium (visible behavior change, and the search request between the window and the backend changes from one result type to a set)
- Base: origin/main at 0ead42c5 (2026-12-27). The project folder is on main at fcf74a28, 50 commits behind; it was not used.

## Intent

The person's words: "Rreplace the tabs on the search page with a single multi-select dropdown menu".

Today the Search view (the sidebar view opened from the Search icon) shows a row of seven buttons under the query field: All, Conversations, Memories, Files, Help, Projects, Thinking, each with a count. Exactly one is active at a time. The person wants that row gone and one dropdown in its place, in which several result types can be on at once. Anyone who searches notices: the row of seven buttons becomes one control, and results from several chosen types appear together.

## Out of scope

- The query field, the Sort by control, the AI overview, the result rows and how a result opens.
- What the search finds and how it ranks matches. The overview keeps reading the whole search, whatever types are selected, as it does today.
- The Codebase Index page (its Repositories tabs are Carbon Tabs on a different page).
- Remembering the selection across app restarts (see Open point 4).
- Filtering by project, date or anything other than result type.

## Requirements

Layout
- REQ-1: The Search view shall show one dropdown labeled "Result type" under the query field, and shall show no result-type buttons or tabs.
- REQ-2: When the dropdown is opened, it shall list six types in this order, each with a checkbox: Conversations, Memories, Files, Help, Projects, Thinking. There is no "All" entry.
- REQ-3: While a search has results, each entry shall show that type's result count; before any search, entries shall show no count.
- REQ-4: While closed, the dropdown shall show how many types are selected, and shall not change size or move other controls when counts or results arrive.

Selection
- REQ-5: When the Search view is first shown, the selected types shall be Conversations, Memories, Files, Help and Projects, with Thinking off (the same results as today's "All").
- REQ-6: When a type is checked or unchecked after a search was submitted, the results shall update to the new selection without running the search again, the list shall scroll to the top, and the dropdown shall stay open.
- REQ-7: When a new query is submitted, the Search view shall keep the current selection and apply it to the new results.
- REQ-8: While a search is running, the dropdown shall be disabled.

Results
- REQ-9: While several types are selected, the results shall be one list (no sections per type), ordered by the Sort by choice across all selected types, with each row naming its type as it does today.
- REQ-10: The result count line shall give the number of rows in the selected types together. A conversation that matches in both Conversations and Thinking shall be one row and count once.
- REQ-11: When "More results" is used, the next rows shall come from the same selection and order, with no row repeated.
- REQ-12: If no type is selected, then the Search view shall show no results, the message "Select at least one result type.", and shall not show an error.
- REQ-13: If the selected types have no matches but other types do, then the Search view shall say "No matches in the selected types. Try another type."; if no type has matches, the message shall stay "Nothing matches “<query>”. Try fewer or different words."

Keyboard and accessibility
- REQ-14: The dropdown shall be reachable with Tab after the query field. Enter, Space or Arrow Down shall open it, Arrow Up and Arrow Down shall move between entries, Space or Enter shall check or uncheck the entry, and Escape shall close it and return focus to it.
- REQ-15: A screen reader shall hear the name "Result type", whether the list is open, and for each entry its name, its count and whether it is checked.

## Design

- Control: Carbon `MultiSelect` from `@carbon/react` (1.123.0, already a dependency). The app does not use `MultiSelect` or `FilterableMultiSelect` anywhere today, so this is its first use. Following `src/renderer/AGENTS.md` ("upstream Carbon controls through the small native-prop adapters in `carbon/`"), add a small adapter beside `carbon/fields.tsx` and use it in `src/renderer/search-page.tsx` in place of the `<nav class="search-scopes">` row. The plain (not filterable) variant, because six entries need no type-ahead filter.
- Why the old row was not Carbon Tabs: a code comment says Carbon Tabs observe their own size and re-render while hidden. The builder must check that `MultiSelect` does not cause the same re-renders or layout shifts in the hidden sidebar view; the layout browser tests below guard this.
- Contract (`src/contracts/project-search.ts`): the request and the page carry `scopes`, a list of types, instead of one `scope`. The "all" value goes away; `counts` keeps one number per type. The page's `total` becomes the count of distinct rows across the selected types.
- Backend (`src/application/project-search.ts`): `page()` already selects rows by a list of kinds for one scope. It takes the union of the selected types' kinds, counts the total with one query over that union (per-type counts cannot be summed, because Conversations and Thinking share conversation rows), and keys paging cursors by the selection and sort.
- Window state (`src/renderer/search-session.ts`): `view.scope` becomes `view.scopes`. A change while an earlier page read is still in flight is allowed and the latest selection wins, so the open menu never disables under the person's cursor. An empty selection sends no request.
- Styles: remove the `.search-scope*` rules from `styles/search.css` and the `.search-scope` entry in `styles/utilities.css`.
- Tests and browser tests that reference the tabs and must change:
  - `src/renderer/search-session.test.tsx`: `changeView({ scope: ... })` cases (lines 149 to 215), "explains empty scopes and empty searches" (about 450), "renders the query and result-type tabs before any search" (about 470; asserts seven labels, `aria-pressed` and seven hidden counts).
  - `src/renderer/search-page-layout.test.tsx`: page fixture with `scope: "all"` and `counts` (lines 63 to 84), and "sorts the submitted search" (224).
  - `src/renderer/search.test.ts`: `scopeLabels` (104).
  - `src/application/project-search.test.ts`: every request and page call that passes `scope` (lines 23 to 301), including the invalid-scope case.
  - `test/control-layout.e2e.ts` (lines 389 to 432): asserts `.search-scope` buttons are disabled while a search runs and takes the "search-running" screenshots of the header.
  - `test/overlay-stability.e2e.ts` (from line 176, "search counts, results and a long overview arrive without moving or fading"): records the boxes of `.search-scope` as `tabs`.
- Also touched, not read in detail: `src/bridge/index.ts`, `src/gateway/operations.ts`, `src/renderer/browser-client.ts` and `src/application/host-search.ts` reference the scope list or the page call. `docs/readme/search.png` shows the old row and will be out of date.

## Evidence

Read at origin/main 0ead42c5 with `git show`, nothing changed in the repository:
- `src/renderer/search-page.tsx` (the row of buttons, `aria-label="Result type"`, disabled while searching or loading a page; empty-result messages; Sort by).
- `src/renderer/search-session.ts` (state is `{ scope: "all", sort: "relevance" }`, held in memory for the life of the view's session; nothing is saved; a scope change re-reads the submitted search).
- `src/contracts/project-search.ts` (`SEARCH_SCOPES`, `SEARCH_SCOPE_KINDS`: "all" covers every kind except thinking), `src/application/project-search.ts` (`page`, counts, cursors, `evidence`), `src/renderer/search.ts` (`scopeLabels`).
- `src/renderer/carbon/` listing and exports, `src/renderer/AGENTS.md`, `package.json`. A search of `src`, `test` and docs for `MultiSelect` found nothing.
- The tests listed under Design. Last change to the Search view: #1193 (2026-12-27); it became a sidebar view in #1157 (2026-12-26).

## Open points

The person approved every suggestion below on 2026-12-27, so these are decided.

1. Which page. I took "search page" to mean the Search view in the sidebar, the only search surface with result-type tabs. The Codebase Index page also has tabs (Repositories and others) but they switch views, not filters. Suggest: Search view only.
2. "All" entry. Suggest: none (REQ-2); selecting types replaces it. Alternative: a "Select all" entry at the top.
3. Default selection. Suggest: the five types of today's "All", Thinking off (REQ-5), so a first search looks as it does now. Alternative: all six on.
4. Remembering the selection. Today the active tab lasts only while the app is open and returns to All after a restart or a database change. Suggest: keep that for this change; saving it across restarts as a later piece of work.
5. Nothing selected. Suggest: allow it and show "Select at least one result type." (REQ-12). Alternatives: refuse to uncheck the last type, or treat none as the default five.
6. One list or sections. Suggest: one merged list in sort order (REQ-9), as "All" works today, since each row already names its type. Alternative: a section per type.
7. When a change applies. Suggest: on each check or uncheck with the menu left open (REQ-6). Alternative: apply when the menu closes, which saves reads but shows nothing until then.
8. Closed label. Suggest: Carbon's standard look, a count tag with "Result type" (for example "5 Result type"), with the tag's clear button unchecking everything. Alternative: list the selected names, which will not fit the sidebar's width with more than two selected.

## Decisions after approval

The person decided these on cards on 2026-12-27, after verification showed where the spec was silent. They add to the spec above and count as part of the approved spec.

### Decided at 16:47 Arizona (all keep what the first build, caf4da3f, does)

1. **Escape on the closed dropdown** unchecks every result type (Carbon's standard behavior). Escape with the menu open only closes it and keeps the selection (REQ-14). The Work Owner had recommended blocking it; the person chose to keep it.
2. **A new query submitted with no type selected** still runs the search. The menu's counts update, the view shows "Select at least one result type." and no rows, and checking a type then shows the matches without searching again. Unchecking the last type after a search sends no request, as the Design section says.
3. **Tab order:** query field, the field's clear button (when the field has text), Search, then the Result type dropdown. That meets REQ-14's "reachable with Tab after the query field"; the dropdown does not have to be the very next stop.
4. **Nothing selected before any search:** no message shows; the results area stays hidden.
5. **The "Clear search" button** is left out of the nothing-selected state. The other two empty states keep it.
6. **Conversations and Thinking both selected:** a shared conversation row is named by its best match, so it can be labeled "Thinking".

### Decided at 17:14 Arizona

7. **The overview's layout shift is not part of S-001.** At the narrowest sidebar width, "Sort by" and the first result move up about 6 px (5.625 CSS px) when a long AI overview finishes loading. The Verifier measured the same movement on main at 0ead42c5, before this change, and the spec puts the AI overview out of scope. REQ-4 is about the dropdown: it shall not change size or move other controls, and it does not. The shift is taken in as its own fix, F-001, after S-001.

### Fixed during the build

REQ-4, the closed dropdown must show the number of selected types also when that number is zero. Fixed in f520a018 and verified in try 2.

### Decided 2026-12-27 (F-002, review points)

8. **A failed page read after a Result type or Sort by change** puts both back to the selection the shown rows belong to and keeps the error, so the dropdown, Sort by, the count line and More results always describe the same rows. Only the latest change's failure does this.

### Not checked by anyone

REQ-15's actual screen reader speech. The accessibility tree (name, open state, each entry's name, count and checked state, and the name at zero) was checked and is right.
