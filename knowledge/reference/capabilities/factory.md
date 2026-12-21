---
id: KB-REF-024
title: "Capabilities: Factory"
domain: reference
kind: reference
status: active
summary: Generated capability spec for the Factory plugin, which builds approved specs under a shared agent-minute budget. Specs are in KB-REF-021.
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
- Purpose: Build a project's approved specs unattended. Add to Factory queue (Factory line or Projects list) queues an approved spec last. Under Projects → Settings → Factory, choose the developer’s provider, model, reasoning level and other supported settings in Build. In Review, use Verify with to choose a separate verifier provider and model settings or follow the developer. Builds inherit defaults at start, including automatically queued specs. Add to Factory queue and Approve and queue let you override either role for one build. Each session checks its settings before work starts. Under Review, turn on Skip independent verification to accept explicit worker results without a separate verifier. Saved project checks and pull request review still apply. Otherwise choose whether to start a new verifier per task round, cap the rounds before the Work Owner asks you to continue, or require fixes through a selected priority. Monotonic Scope limits blocking findings to defects introduced in the latest task round. Task rounds and pull request reviews have separate limits. On its schedule the Factory builds the first queued spec from the base branch's current commit on GitHub, on a branch of its own, up to Builds at once side by side (1 by default, configurable to any positive whole number), each in its own worktree, with the provider it was queued with, else the Factory's Build with setting, else Code60's default provider; while GitHub cannot be read the spec waits in Queued. It pushes, opens a pull request, has it reviewed and repairs the findings. Each of the line's ten stages has a gate, shared by every project, that a person or the system controls: the system moves one spec in every few minutes (Relay writes the next step, the Factory approves, queues, starts a build, sends it to review, merges it, marks it Done), while a person's gate holds the spec until play is pressed on it. With Deploying's gate the system's, it merges an approved pull request once its checks pass and follows the merge's checks to Done. Until a spec's pull request merges, it reads it in every stage: a merge by anyone stops its build or repair and follows the merge's checks to Done; a close ends a review or repair in Needs attention. A project's approved pull requests merge one at a time, in the order they passed Deploying's gate. At its turn, if the base branch moved (another spec merged, or it conflicts or is behind), the Factory merges it into the build's branch (never a rebase), has a repair resolve conflicts, pushes and has the new commit reviewed: up to 3 times per build with conflicts, 10 without. It labels the spec's GitHub issue and pull request with the stage (code60: then queued, building, in-review, deploying, needs-attention or done). Repairs are more tasks of the build's workflow. When a later step stops, that workflow retries it (up to three times) or opens a question there with choices (at the review limit, repair with as many reviews again, else take the step again; leave it to you; back to Ready), a note reaching the repair as guidance; the rest goes to Needs attention, where Continue retries the step without rebuilding. Workers and verifiers can use code60_collaborate to ask the Work Owner or named advisers for advice in parallel within the build budget. The Work Owner resolves blocked tasks against approved requirements and asks for your decision with a recommendation only when necessary. Reply in the capability chat. Delivery can retry an unavailable Work Owner.
- Access: Open Factory to follow delivery from Draft through Ready, Queued, Active, Review, Merging and Done. A request that needs attention stays at the step where work stopped. Select a spec title to open the spec dialog. Creating a spec opens its draft in the same dialog. Edit files, approve requirements, manage delivery or resume the Work Owner conversation without leaving Factory.
- Prerequisite: database
- Agent access: existing-tools
- Confirmation: None.
- Limits: One Factory per project, each off until a person turns it on. It works only while Code60 runs with the project open and the checkout is free. It pushes only its own branch, with your Git sign-in, and never builds from a local branch. It changes only its own code60: stage labels; a label it cannot set is tried up to four times and never stops a build. Deploying's gate is a person's by default (the system's where a person had turned merging on before), so merging waits for Merge; it never bypasses branch protection, and leaves changes to .github, CODEOWNERS, SECURITY.md, CONSTITUTION.md or saved paths to a person only where a setting says so. Permissions a build asks for are denied unless a setting allows all. A system gate pulls at most one spec every 1 to 1,440 minutes; backpressure limits run from 1 to 999 specs; one allowance of up to 10,080 active agent-minutes per build. Optional project caps still apply. Worker, verifier, Work Owner, subagent and review turns share the balance. Only a person may add time under Delivery. Gates act only for open projects. A system gate asks the spec's Work Owner to write a step once per spec change, in its next free turn; an unchanged spec shows Waits for a change. Only a person saves the gates or lets a held spec through. A spec queued while its Factory is off waits until it is on. A spec can be queued only with a connected provider; while the provider it names is not connected it waits in Queued, uncounted, and the next spec may build first. The reviewer always uses Code60's default provider, as a read-only agent: it reads the whole diff and the reviewed commit's files in a private copy, and can change nothing, run nothing and reach no network, so a change of any size is reviewed. Only the Factory moves a spec out of Queued, except Back to Ready, which also stops a build. A spec rewritten after it was queued goes back to Draft, to be approved and queued again. No agent can turn it on or change its settings or limits. Relay alone answers for its result: it may approve a fully written spec, queue an approved one (with a connected provider when you ask it for one), continue or move back to Ready a stopped one, and pull now, with the same checks as the page, and the spec's note says when Relay acted. Custom Assistants and project chats cannot. With Retry failed work on, the Debugger's repair may also queue a stopped spec again. A spec's tokens are Usage's estimates, kept 90 days; reviews from before Code60 recorded which build they read are not counted, and turns from before Code60 kept a spec's stages count in Building.
- Pages: `factory`
- Settings sections: none
- Tools: `code60_factory_status`, `code60_approve_spec`, `code60_factory_control`
