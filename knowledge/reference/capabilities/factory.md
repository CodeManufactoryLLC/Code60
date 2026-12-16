---
id: KB-REF-024
title: "Capabilities: Factory"
domain: reference
kind: reference
status: active
summary: Generated capability spec for the Factory plugin, which builds a project's approved specs unattended. Specs are in KB-REF-021.
updated: 2026-11-30
code_refs:
  - src/contracts/knowledge.ts
  - src/contracts/navigation.ts
tags:
  - capabilities
  - plugins
  - factory
  - reference
---

# Capabilities: Factory

Generated from `src/contracts/knowledge.ts`. Do not edit by hand; run `npm run generate:capabilities`.

Schema version: 1

## Factory

- ID: `factory`
- Status: experimental
- Purpose: Build a project's approved specs unattended. When a spec is approved, Add to Factory queue on the Factory line or the Projects list queues it last. On its schedule the Factory reads the base branch from GitHub and builds the first queued spec from that exact commit on a branch of its own, one at a time, with the provider it was queued with, else the Factory's Build with setting, else Code60's default provider; while GitHub cannot be read the spec waits in Queued. It pushes it, opens a pull request and has a reviewer read it and repairs its findings. With merging on, it merges an approved pull request once its checks pass and follows the merge commit's checks to Done. It reads each spec's pull request in every stage until it is merged: a merge by anyone stops the spec's build or repair and follows the merge commit's checks to Done, and a close ends a review or repair in Needs attention. When the base branch moved and an approved pull request conflicts with it or is behind it, the Factory merges the base branch into the build's branch (never a rebase), has a repair resolve the conflicts, pushes, and has the reviewer read the new commit, up to three times per build. It labels the spec's GitHub issue and pull request with the stage (code60:queued, code60:building, code60:in-review, code60:deploying, code60:needs-attention, code60:done). Repairs are more tasks of the build's workflow. When a later step stops, that workflow retries it (up to three times) or asks you there; the rest goes to Needs attention, each an Inbox alert and a Debugger case that open the spec, where Continue retries the step without rebuilding. A build or repair that cannot go on (retries, minutes, provider, a stage check) waits with a question: the spec keeps its stage, an Inbox alert opens the spec's Workflow tab and your answer lets it go on; waiting counts toward no limit.
- Access: Always on; Sidebar → Factory, or the Code60 wordmark in the header once a database is connected, opens on Line: a flowchart of Carbon diagram cards, one per stage (Draft down to Done, Needs attention beside Building, In review and Deploying, Running beside the queue), each listing every project's specs newest first as rounded cards titled with their project, each title opening the spec, each spec from Queued on naming under its title the provider that builds it (hover says why), each card's Actions as on the Projects list, Watch on each spec in Building, In review, Deploying, Needs attention, Done or Running (opens a dialog with the live view of the workflow that built it: its tasks and activity, and the Factory's review, repair, merge and check steps after the build; while the spec's review runs, the reviewer's text so far streams above it as plain text, its latest 20,000 characters, kept in memory only and gone when the review ends or is stopped), and New spec in the page header or Draft's + button (asks for the project, then opens the new spec); Queued's card counts down to the soonest next pull, or shows Waiting while a spec builds, Closed while the project is not open, or Off while its Factory is off; Building's Pull now button asks for confirmation, then has each Factory with a queued spec pull at its next check without waiting out its minutes between builds (off while nothing queued can start, its hover text saying why); Sidebar → Projects → a project → Settings shows that project's Factory, or New Factory (Project, Build, Review, Merge) when it has none, which turns it on; there a timer counts down to its next pull from the queue (the first of its checks, every 30 seconds, after its minutes between builds), or says why it pulls nothing (off, project closed, build or review still running); its switch and settings with Save come next; Stages lists each stage (Draft for specs being written or approved but not queued, then Queued, Building, In review, Deploying, Needs attention, Done) as a flowchart of cards (down arrows through the pipeline, arrows across to Needs attention from Building, In review and Deploying) with each spec as a collapsed row showing its title, which opens to show its note, the provider that builds it and why (the one its build started with, else the one chosen when it was queued, the Factory's Build with or Code60's default) and its pull request, Open spec (the spec on the Specs page, with its build, pull request and activity) and Open Workflow (the spec's Workflow tab); a Ready spec's Actions on the Line or the Projects list → Add to Factory queue, which asks which provider builds it (the Factory's own or a connected one) when more than one is connected; Build with in a project's Factory settings picks the Factory's own; Back to Ready takes a spec out of the queue or stops its build
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: None.
- Limits: One Factory per project, each off until a person turns it on. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in, and never builds from a local branch. It changes only its own code60: stage labels; a label it cannot set is tried up to four times and never stops a build. Merging is off by default, never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person only where a setting says so. Permissions a build asks for are denied unless a setting allows all. At most 1,440 minutes between builds, 10,080 per build, 10 builds per spec. A spec can be queued while the project's Factory is off; it waits until the Factory is on. A spec can be queued only with a connected provider; while the provider it names is not connected it waits in Queued, uncounted, and the next spec may build first. The reviewer always uses Code60's default provider. Only the Factory moves a spec out of Queued, except Back to Ready, which also stops a build. A spec written again after it was queued goes back to Draft, to be approved and queued again. No agent can turn it on or change its settings or limits. Relay alone answers for its result: it may approve a fully written spec, queue an approved one (with a connected provider when you ask it for one), continue or move back to Ready a stopped one, pull now and answer a waiting build's question, with the same checks as the page, and the spec's note says when Relay acted. Custom Assistants and project chats cannot. With Retry failed work on, the Debugger's repair may also queue a stopped spec again.
- Pages: `factory`
- Settings sections: none
- Tools: `code60_factory_status`, `code60_approve_spec`, `code60_factory_control`
