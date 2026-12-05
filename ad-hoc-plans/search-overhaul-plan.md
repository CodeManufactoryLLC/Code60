# Search overhaul plan

Status: accepted. Phase 0 is implemented; phases 1 to 4 are not started. Open decisions
(section 7) use the recommended defaults until the owner says otherwise.

## 1. Goal

Make Search the front door of Code60: one box that searches help, projects, conversations,
memories, code, settings and commands, answers quickly, shows each result's content in
place on one scrolling page, and streams a cited AI answer without ever blocking the results.

## 2. What is wrong today

Findings from the code on `main` at `c22091aa`:

1. **Form, not search.** Search runs only on the Search button. Record type and Sort are
   dropdowns, and changing one shows "Unapplied Search Changes"
   (`src/renderer/search-page.tsx`).
2. **Slow by construction.** Each query rereads every project's whole saved history and up to
   32 folders of files into a throwaway SQLite file, and shows nothing until the scan ends
   (`src/application/project-search.ts`, `src/application/project-search-reader.ts`). There
   is no persistent index.
3. **Naive matching.** Lowercase substring AND of every term; no stemming, typo tolerance or
   semantics. Ranking is mostly title term count.
4. **Narrow corpus.** Project identity, transcripts and about 24 files per project. Memories,
   help, Relay and Custom Assistant chats, settings, pages, commands, rules, prompts and
   workflows are missing.
5. **Raw events as results.** Each streamed message or thought is its own row, titled
   `Message / claude / a1b2c3`, with no grouping by conversation.
6. **Preview as an afterthought.** An accordion drops a 4,000 character `<pre>` into the
   list; archived chats open a modal.
7. **Serial, slow overview.** The overview starts after the full scan, spawns a whole ACP
   agent per query (`oneShot`, five minute timeout), returns all at once and sees only the
   first 20 excerpts.

Code60 already ships what good search needs and Search uses none of it: the bundled
`jina-embeddings-v2-base-code` embedder, FTS5 and vectors in `memory-store.ts`, `chunks_fts`
in `codebase-store.ts`, the RAG store, and the generated capability catalog in
`src/contracts/knowledge.ts`, which is effectively the help corpus.

## 3. Principles

| Principle | Bar |
| --- | --- |
| Instant | First results under 150 ms after a keystroke; no Search button |
| Everything | One box over conversations, memories, code, files, help, projects, settings, pages, commands |
| See before you jump | Snippets and Show more reveal content in place; one page scroll, no nested scroll areas |
| Answers, not just links | A cited answer streams on its own and never blocks results |
| Act from the result | Open, resume, continue in chat, edit or forget a memory, jump to a setting |

## 4. Experience

- **Entry points.** One engine, two surfaces: a global ⌘K overlay (quick mode, replacing the
  Commands palette) and the Search page (deep mode). ⌘↵ in the overlay expands into the page.
- **Query box.** Search as you type (lexical after about 80 ms idle, semantic after about
  250 ms). Optional operators with autocomplete: `in:`, `type:`, `by:`, `after:`, quoted
  phrases. Pasting a run ID, branch or PR number jumps to it.
- **Source chips with counts** replace the dropdowns. "All" shows the best few per source.
- **Result units people recognise.** One row per conversation with its match count; thoughts
  hidden unless asked for; memories with scope and provenance; code with path and line; help
  with a deep link; settings, pages and commands runnable in place.
- **Web-search layout** (revised after the first build: a side preview pane made the page a
  set of adjacent scroll areas). One column like a web search page: breadcrumb, link title,
  snippet; conversation matches as site links; Show more expands content in place. Formerly:
  a preview pane that followed the keyboard selection: conversation transcript scrolled to
  the match with step-through between matches; files highlighted at the line; memories
  editable; help rendered with "Take me there"; projects summarised.
- **Answer card.** Automatic for question-shaped queries, ⌘↵ otherwise. Streams; citations
  expand and scroll to their result instead of navigating away; "Continue in chat" seeds a
  Relay conversation; discloses what it sends to the provider; cached per query and index
  version.
- **Empty and zero-result states.** Recent searches, recent items, suggested questions, index
  status; semantic neighbours, "Ask anyway" and relevant help when nothing matches.
- **Trust footer.** What was searched and how fresh the index is; per-source problems inline.

## 5. Architecture

1. A persistent per-database index under `.code60_workspace`: `documents` (id, source,
   project, kind, title, body, deep link, time, metadata), FTS5 (plus trigram for
   identifiers), vectors from the bundled embedder in a worker process.
2. Incremental indexers: run events as they stream; chat-store and checkpoint changes
   (keeping today's rewound, hidden and archived masking); project docs on HEAD or save; the
   help catalog at build time.
3. A `SearchSource` port (`query`, `preview`, `open`). Memories and the codebase index are
   queried in place, not copied.
4. Hybrid ranking by reciprocal rank fusion with recency, current project, title, exact ID
   and per-source priors.
5. Streaming results over the bridge, per source, keyed by `requestId`.
6. Fast answers: warm helper on page open, streamed text, vector top-k evidence under a token
   budget, optional "Answer model" setting. `utility.search-overview` keeps its guardrail and
   eval (`EVAL-*`).
7. Later, a `code60_search` agent tool.

## 6. Phases

| Phase | Ships |
| --- | --- |
| 0, quick wins | Web-search layout with in-place expansion; one result per conversation; thoughts hidden by default; source chips instead of dropdowns; memories and help as sources |
| 1, instant | Persistent FTS index, incremental indexers, streamed results, search as you type |
| 2, smart | Hybrid semantic ranking, streamed answer with warm helper, citations bound to results, Continue in chat |
| 3, everywhere | ⌘K overlay merged with Commands, pages and settings as results, operators, recent and saved searches |
| 4, compounding | `code60_search` agent tool, answer cache, Mission Control metrics |

Success metrics: time to first result p50 under 150 ms; answer first token p50 under 2 s
warm; zero-result rate under 5%; share of searches ending in an opened result or used answer;
⌘K share of navigation.

Governance touched: the `search` capability in `src/contracts/knowledge.ts`
(`npm run generate:capabilities`), the `utility.search-overview` eval, `UX-*`, and the
platform seam for file watching.

## 7. Open decisions (defaults in force)

1. Merge ⌘K Commands into Search: **yes**.
2. Answer trigger: **automatic for question-shaped queries, ⌘↵ otherwise**.
3. Answer model: **add a separate "Answer model" setting**; reuse the orchestration provider
   until it exists.
4. Scope: **connected database only** for now.
