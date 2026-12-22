# UX review: task records

Reviewed 2026-12-21: the draft [task-records.md](task-records.md), against the code at `bb78bcef`.

**Superseded:** the reviewed draft was replaced by [Workstreams](workstreams.md) on the same day.

**Verdict: the storage design holds, but the workflow around it does not yet.** Plain files read fresh every time work well for people, agents and recovery. The list would still go wrong in ordinary use, because nothing prompts the Work Owner to finish tasks, build links break on a rebuild, and the Work Owner would have two task lists.

**Words.** An outcome is what Code60 mostly calls a "spec" or a "capability" today. [The spec](task-records.md) defines the terms.

**Method.** This is a desk review: code and spec reading, 19 user stories and three simulated timelines. No users were interviewed and no screen was built or measured. Stories are scored against the draft spec, since none of it exists yet.

## Personas

| | A. Solo maintainer | B. Product lead | C. Consultant |
|---|---|---|---|
| Who | Priya, alone | Tomas, with one engineer, Wen | Dana, alone, for four clients |
| Work | Leaves the Factory running overnight | Mostly research and documents, some code | Five outcomes at once, long gaps between visits |
| Constraint | Looks for 10 minutes in the morning | Does not edit JSON or read Git | Must explain what was delivered and why |
| Success | Knows at a glance what finished and what needs them | Tracks findings beside code changes | Returns after three weeks and trusts the list |

The **Work Owner** is a user of this design too. It writes nearly every record, so work the design leaves to its memory is a usability cost.

```mermaid
flowchart LR
  P["Person"] -->|"asks in chat"| WO["Work Owner"]
  P -->|"edits file"| R["tasks/&lt;id&gt;/task.json"]
  WO -->|"code60_tasks"| R
  W["Build agents"] -->|"files tool"| R
  F["Factory"] -->|"adds pull request"| R
  R -->|"every 5 seconds"| T["Tasks tab"]
  F -.->|"nothing sent at Done (G1)"| WO
  R -.->|"no notice of edits (G8)"| WO
  R -.->|"blocked is silent (G4)"| P
```

## User stories

| Phase | Stories | Covered | Partial | Gap |
|---|:---:|:---:|:---:|:---:|
| 1. Setup | US-1 to US-2 | 1 | 1 | 0 |
| 2. Intake and planning | US-3 to US-6 | 2 | 1 | 1 |
| 3. Execution and supervision | US-7 to US-11 | 0 | 3 | 2 |
| 4. Review and integration | US-12 to US-13 | 0 | 1 | 1 |
| 5. Release and upgrade | US-14 to US-15 | 1 | 0 | 1 |
| 6. After release | US-16 to US-19 | 2 | 2 | 0 |
| **Total** | **19** | **6** | **8** | **5** |

### Phase 1: Setup

- **US-1 Covered.** *As Dana, I open an existing outcome and it works as before.* There is no migration, and an empty list is valid (Existing outcomes).
- **US-2 Partial.** *As Tomas, I open Tasks and know what it lists.* People already see "task" used for a whole outcome and for a build step (G7).

### Phase 2: Intake and planning

- **US-3 Partial.** *As a Work Owner, I split a request into tasks and assign them.* The new tool does this, but plans already hold tasks with states and assigned workers (G3).
- **US-4 Gap.** *As Tomas, I add a task, or cancel one, in a few seconds.* The tab is read-only. The choices are an agent turn or hand-written JSON (G5).
- **US-5 Covered.** *As Wen, I add a record with my own editor or script.* Four fields are enough, and a mistake is listed with its reason (REQ-3.4).
- **US-6 Covered.** *As Priya, one damaged or hostile record does not harm the rest.* Other tasks still list, and task text is data (REQ-3.4, 6.2).

### Phase 3: Execution and supervision

- **US-7 Partial.** *As Priya, I see who works on each task.* It depends on the Work Owner adding a run id by hand after each dispatch (G6).
- **US-8 Gap.** *As Priya, I learn that a task has been blocked since 02:00.* Blocked has no reason, no named person and no signal outside the tab (G4).
- **US-9 Gap.** *As Priya, a failed build is queued again and the task keeps its pull request link.* A new build has a new id, so the link points at the old one (G2).
- **US-10 Partial.** *As Tomas, I correct a task and the Work Owner acts on it.* It sees the edit only when it next reads the list (G8).
- **US-11 Partial.** *As a worker, I add a finding while the Work Owner edits the same task.* Nothing is lost, but one of them must resend up to 20,000 characters of notes (G10).

### Phase 4: Review and integration

- **US-12 Partial.** *As Dana, I see every result and whether its pull request merged.* The table shows title, status and agents. Results need a click per task, and the spec does not say where pull request state comes from (G9).
- **US-13 Gap.** *As Dana, I am told that three tasks are open before I approve or merge.* Nothing outside the tab mentions tasks (G4).

### Phase 5: Release and upgrade

- **US-14 Gap.** *As Priya, the pull request merges and its task gets finished.* The Work Owner decides, but it is never told of the merge (G1).
- **US-15 Covered.** *As Dana, I go back to an older Code60 without losing tasks.* It treats them as ordinary files, and a newer format is refused with a reason (REQ-3.5).

### Phase 6: After release

- **US-16 Covered.** *As Dana, I lose the cached state and still have my list.* The folder is the list (REQ-3.3). Losing the whole project database is out of scope, and the spec says so.
- **US-17 Partial.** *As Dana, I keep a long list readable.* Finished tasks stay in place, cannot be removed in Code60 and count towards the 200 limit (G11).
- **US-18 Covered.** *As Dana, I read what changed in a task.* Saves through Code60 keep their author and the last 10 versions. External saves appear when Code60 next writes the file.
- **US-19 Partial.** *As Dana, I delete an outcome and know what happens to its tasks.* The files stay on disk, but Code60 can no longer reach them (G12).

## Gap register

| Priority | Gap | Evidence | Fix |
|---|---|---|---|
| **P0** | **G1. Nothing prompts the Work Owner to finish a task.** The spec leaves "done" to the Work Owner, but Code60 sends it no message when an outcome reaches Done. Tasks stay "in progress" after they ship. | `moved()` returns before posting when the status is Done, [spec-chats.ts:217](../../src/application/spec-chats.ts). Draft decision 3. | When a linked build merges and its tasks are unfinished, post one message that names them. Send nothing when there are none. |
| **P0** | **G2. Build links break on a rebuild.** Every build gets a new workflow id. The note that says a build started does not include the id either. | [host.ts:2813](../../src/application/plugins/factory/host.ts); note text in [spec-prompts.ts:136](../../src/contracts/spec-prompts.ts). | Replace the workflow link with one flag, "delivered by this outcome's build". Code60 then links whichever build opens a pull request. Skip done and cancelled tasks. |
| **P0** | **G3. The Work Owner gets two task lists.** Its plans already have tasks, states, evidence and a required `planTaskId` on workers. The draft spec does not mention them. | [mcp-tools.ts:442, 463 and 510](../../src/contracts/mcp-tools.ts); [host-plans.ts](../../src/application/host-plans.ts), `planTask`. | Choose one owner for progress. See decision 1. |
| **P1** | **G4. Blocked and unfinished tasks are invisible outside the tab.** | REQ-5.1 is the only surface. | Require a short reason for blocked. Show counts on the tab ("Tasks 3") and one line in Delivery, Merging and Done, such as "3 tasks open, 1 blocked". Do not stop the merge. |
| **P1** | **G5. People cannot make simple changes.** The Files tab has no delete either. | Draft decision 2; actions in [capability-files.ts](../../src/contracts/capability-files.ts). | Add **New task**, a status menu and title and notes editing. See decision 2. |
| **P1** | **G6. Linking a worker is manual.** A forgotten link shows a busy task as unassigned. | REQ-4.1; dispatch takes `planTaskId` only, [mcp-tools.ts:601](../../src/contracts/mcp-tools.ts). | Add an optional task id to dispatch, send and resume. Code60 writes the link. |
| **P1** | **G7. "Task" already means other things on screen.** The draft calls this a problem in the code only, which is wrong. | "track its tasks", [project-tasks-page.tsx:174](../../src/renderer/plugins/tasks/project-tasks-page.tsx); "built this task", [host.ts:2740](../../src/application/plugins/factory/host.ts); "Max rounds per task", [factory-fields.tsx:237](../../src/renderer/plugins/factory/factory-fields.tsx); "Delete the spec … and its task?", [specs/host.ts:490](../../src/application/plugins/specs/host.ts). | Say "outcome" in the first two. Rename the third to "Max rounds per build step". Drop "and its task" from the last. Do it in the separate renaming work, before the Tasks tab ships. |
| **P1** | **G8. The Work Owner does not learn of edits by others.** Notify fails while it is busy, which is when people most want it. | [spec-chat.tsx:117](../../src/renderer/spec-chat.tsx). | At its next turn, tell it which tasks others changed. Do not start a turn for it. |
| **P1** | **G9. The list hides the results.** | REQ-5.1; Record format says state is looked up but names no source. | Add a Results column with files and pull requests. Read state from the Factory item or its saved merges first, then GitHub. Show "State unknown" when neither answers. |
| **P2** | **G10. Adding one note resends all notes.** | Agent tool: "An update replaces each list or text field it names". | Add an `addNote` field that appends, and retry it automatically after a conflict. |
| **P2** | **G11. Finished tasks crowd the list, and creation past 200 is undefined.** | Reading and writing: only listing past 200 is described. | Put finished tasks in a collapsed group. Count only unfinished tasks towards the limit and refuse creation past it. |
| **P2** | **G12. Deleting an outcome strands its task files.** | Only rows are deleted, [store.ts:457](../../src/application/plugins/specs/store.ts); access then fails, [documents.ts:150](../../src/application/plugins/specs/documents.ts). | The delete message says only "This cannot be undone." Add that the folder stays on disk, and offer to open it first. |
| **P2** | **G13. Two texts break the UI rules.** The empty state explains itself, and a broken record could show a folder name and a parser message. | UX-3.2.6 and UX-3.3.2 in [ui-ux-standards.md](../../knowledge/governance/ui-ux-standards.md). | Use "No tasks." with **New task**. Use "Could not read this task." with **Open file**, and keep the technical reason in the agent result. |

## Timelines

### A. Priya: two weeks with the Factory running overnight

**Week 1**
- **Monday.** Priya asks for a retry feature and a check of the current error rates. The Work Owner creates two tasks. **Smooth:** the investigation needs no pull request to count as done.
- **Tuesday, 01:40.** The laptop sleeps and the provider connection drops. The build fails and is queued again. The second build opens pull request 88, but the task links the first build. `[G2]`
- **Tuesday, 02:00.** The investigation needs access to a dashboard. The Work Owner marks it blocked. `[G4]`
- **Tuesday, 08:10.** Priya checks the Factory page for ten minutes. It shows one merge and nothing about the blocked task. `[G4]`
- **Wednesday.** Priya opens the tab. The retry task, live since Tuesday, says "in progress" with no pull request. `[G1, G2]` Priya stops trusting the list.

**Week 2**
- **Monday.** Priya edits `task.json` in an editor and leaves out a comma. **Smooth:** the tab shows that one task as unreadable and the rest as normal.
- **Thursday.** The Work Owner starts three workers and links two. The third task looks idle, so Priya asks for a worker it already has. `[G6]`

### B. Tomas and Wen: a research-heavy sprint

**Week 1**
- **Monday.** Tomas sees "Open a project to track its tasks" on Projects, then Tasks inside an outcome, and asks Wen which one to use. `[G7]`
- **Tuesday.** The Work Owner proposes a plan with five tasks. After Tomas accepts it, the Tasks tab is empty while the plan shows progress. `[G3]`
- **Wednesday.** Tomas wants to cancel one task. It takes a chat message and a full agent turn. `[G5]`

**Week 2**
- **Monday.** Wen corrects a task's brief in an editor. The Work Owner is mid-turn, so Notify fails, and it dispatches a worker with the old brief. `[G8]`
- **Tuesday.** A worker and the Work Owner add notes to the same task. **Smooth:** neither overwrites the other. The refused one resends everything. `[G10]`
- **Friday.** Tomas prepares a review and opens nine tasks one by one to collect the documents. `[G9]`

### C. Dana: back after three weeks

- **Day 1.** Dana opens an outcome with 60 tasks, 48 of them finished and mixed in with the rest. `[G11]` **Smooth:** version history shows who changed a disputed brief.
- **Day 2.** A production incident needs a hotfix. Dana approves the change and is not told that a related task is still open. `[G4]`
- **Day 3.** The client asks which pull requests merged. One was opened outside the Factory, and the tab cannot say. `[G9]`
- **Day 5.** Dana deletes a finished client's outcome and later needs its research. The files exist, but Code60 does not say where. `[G12]`

### What the timelines add

- **Within the current design:** G1, G2, G4 and G6 to G13. Each is a small change to this spec.
- **Your decision:** G3 and G5. They change what the feature is.

## What all three share

1. **Code60 should record what it already knows.** It knows which worker it started, which build opened a pull request and when that merged. The draft asks the Work Owner to copy these by hand (G1, G2, G6).
2. **Exceptions should find the person.** Blocked and unfinished tasks need a count where people already look (G4).
3. **One word and one list for one idea** (G3, G7).

| | Fix before approval | Fix in the same release | Can follow |
|---|---|---|---|
| Gaps | G1, G2, G3 | G4 to G9 | G10 to G13 |
| Helps most | Priya | Tomas and Dana | Dana |

Keep as they are: one file per task, no index, conflict refusal, per-file failure, and cancel instead of delete.

**Not checked:** whether another section fits the outcome's switcher. Each section is 5.5rem wide and the row scrolls sideways when it runs out of room ([specs.scss:1296](../../src/renderer/carbon/specs.scss)). Check it with the chat panel open when the tab is built.

## Decisions

1. **Plans and tasks (G3).**
   - **A. Tasks replace plans for Work Owners (recommended).** Work Owners lose the plan tools. Other chats keep them. One list, no approval step for splitting work.
   - **B. Keep both and connect them.** Accepting a plan creates its tasks, and progress is recorded only on the tasks. People can still approve a split first, at the cost of more machinery.
2. **Editing in the tab (G5).**
   - **A. Simple edits in this version (recommended).** New task, status, title and notes. Links stay with Code60 and the Work Owner.
   - **B. Read-only for now,** as drafted. Smaller, but every correction needs an agent turn or JSON.
