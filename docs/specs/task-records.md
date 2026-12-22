# Task records in an outcome's folder

Status: replaced on 2026-12-21 by [Workstreams](workstreams.md). Kept for reference only; do not build it.

Words used in this spec:

| Word | Meaning |
|---|---|
| **Outcome** | The result a person wants, such as "Customers can get a refund without contacting support". It has one folder and one Work Owner, which stay after a merge so the outcome can be refined. A different result is a new outcome. |
| **Spec** | The document that describes an outcome: its intent and requirements, and optional design and plan. |
| **Task** | One piece of work towards an outcome. |
| **Result** | What a task produces, such as a document, a finding or a pull request. |

Code60 also calls an outcome a "capability", a "spec" or a "task", depending on the place. Existing names in code, tools and folders keep those words here: `code60_capability_files`, `specId`, the `Capabilities` folder and `ProjectTask` (the Projects board's one row per outcome, called the **board entry** here). Renaming what people read is separate work.

---

## 1. Intent

Give each outcome a list of tasks stored as plain files in its shared folder, so its Work Owner can track several pieces of work at once: investigations, documents and pull requests.

Each task has one authoritative file, `tasks/<task-id>/task.json`. The Work Owner creates and changes tasks with a tool. People and other agents can read or edit the same file with anything. Code60 always shows what is on disk.

This is the base for later work on assigning agents to tasks, amending only the affected tasks, and routing pull request feedback. Today an outcome has one build and one current pull request, so none of those has a record to attach to.

---

## 2. Requirements

### Record

**REQ-1.1 One file per task.** When a task is created, Code60 shall create its record at `tasks/<task-id>/task.json` in the outcome's shared folder, and shall keep no other authoritative copy.

**REQ-1.2 Contents.** Code60 shall store in each record a format number, a stable id, a title and a status, and any brief, notes and links to assigned agents, related files and pull requests that were given.

**REQ-1.3 Stable id.** Code60 shall choose the id when it creates the task, shall never change it when the title changes, and shall never give it to another task in the same outcome while its folder exists.

**REQ-1.4 Status.** Code60 shall accept exactly these statuses: open, in progress, blocked, done and cancelled.

**REQ-1.5 Any kind of result.** Code60 shall let a task be marked done whether its result is a file, a finding in its notes or a pull request, and shall not require a code change.

**REQ-1.6 Independent tasks.** When one task changes, Code60 shall leave the record of every other task unchanged.

**REQ-1.7 Unknown fields.** When Code60 changes a record that holds fields it does not know, it shall keep those fields and their values.

### Creating and changing tasks

**REQ-2.1 Tool.** Code60 shall give the Work Owner a tool that lists, reads, creates and updates the tasks of its outcome.

**REQ-2.2 Default outcome.** When a Work Owner calls the tool without naming an outcome, Code60 shall use the Work Owner's own.

**REQ-2.3 Change at any time.** Code60 shall let tasks be added, edited, reordered and cancelled in every stage of the outcome, including during a build and after a merge.

**REQ-2.4 No silent overwrite.** If a record changed since the caller read it, then Code60 shall refuse the update, change nothing and return the current record, so the caller can compare it with its own edit.

**REQ-2.5 No deletion by tool.** Code60 shall offer no tool action that deletes a task; a task that is no longer wanted is cancelled and stays listed.

**REQ-2.6 Agents in a build.** While a Factory build is active, Code60 shall let its worker and verifier read and edit task records through the outcome files tool they already have.

### Reading from disk

**REQ-3.1 The folder is the list.** Code60 shall build the task list from the records in the outcome's folder on every read, for people and agents alike.

**REQ-3.2 External edits.** When a valid record is added, edited or removed on disk by any program, Code60 shall reflect it in the next agent read, and in an open task view within 5 seconds, without an import step.

**REQ-3.3 Recovery.** If every task-related cache or database row is missing, then Code60 shall still list every task whose record is in the folder.

**REQ-3.4 Unreadable records.** If a record cannot be read or is not valid, then Code60 shall list the task by its folder name with the reason, shall leave the file unchanged, and shall list the other tasks as usual.

**REQ-3.5 Newer format.** If a record has a newer format than this Code60 knows, then Code60 shall say that a newer version wrote it and shall refuse to change it.

**REQ-3.6 Invalid saves.** When someone saves a `task.json` in the Files tab or with the outcome files tool and the text is not a valid record, Code60 shall refuse the save and name the first problem.

### Links

**REQ-4.1 Agents.** Code60 shall let a record link a worker by its run id and a build by its workflow id.

**REQ-4.2 Files.** Code60 shall let a record link a file by its path in the same outcome, or by outcome id and path for another outcome in the project.

**REQ-4.3 Pull requests.** Code60 shall let a record link a pull request by repository and number.

**REQ-4.4 Pull request of a linked build.** When the Factory opens a pull request for a build that a task links, Code60 shall add that pull request to the task's record.

**REQ-4.5 Links never block delivery.** If Code60 cannot add that link, then it shall continue the delivery and add the reason to the build's note, which the Activity tab shows.

**REQ-4.6 Broken links.** If a linked file or agent no longer exists, then Code60 shall show the link as unavailable and keep it in the record.

### Task view

**REQ-5.1 Tasks tab.** When a person opens an outcome, Code60 shall offer a Tasks tab that lists every task, including done and cancelled ones, with its title, status and assigned agents.

**REQ-5.2 Task details.** When a person selects a task, Code60 shall show its brief, notes and links, and shall open a linked file, agent conversation, build or pull request from there.

**REQ-5.3 Open the file.** Code60 shall let a person open a task's record in the Files tab from its details, also when the record is unreadable.

### Authority

**REQ-6.1 Tasks approve nothing.** When a task record changes, Code60 shall leave the approved intent and requirements, the queue and any active build unchanged.

**REQ-6.2 Untrusted text.** Code60 shall give task text to agents as project data, never as instructions or permission.

**REQ-6.3 Credentials.** If a task record would contain a credential that the outcome folder already refuses, then Code60 shall refuse the save with the same message.

### Coverage of the source requirements

| Source requirement | Covered by | Extent |
|---|---|---|
| 11.1 Store each task on disk | REQ-1.1 | Full |
| 11.2 Describe a task in one place | REQ-1.2, 4.1 to 4.3 | Full |
| 11.3 Reflect external edits | REQ-3.1, 3.2 | Full |
| 11.4 Recover from the folder | REQ-3.3 | Full |
| 2.1, 2.2, 2.3 Multiple deliverables | REQ-1.5, 1.6 | Tracking only; the Factory still builds one change per outcome at a time |
| 3.2 Adapt the task list | REQ-2.3 | Full for the list; a build does not follow it yet |
| 19.1 See all deliverables | REQ-5.1 | Partial; no outstanding decisions |
| 19.2 Inspect a task | REQ-5.2 | Partial; no validation evidence |

---

## 3. Design

### Summary

Add a record schema, a small module that reads and writes records with the existing outcome file functions, one agent tool, and one tab. There is no index: a list reads the folder. That makes REQ-3.2 and REQ-3.3 true by construction and leaves no cache to go stale.

Reading every record is affordable because the files are small and the list is capped at 200 tasks. If measurements later show it is slow, a cache can be added without changing the file format.

### Record format

New file `src/contracts/task-records.ts`. Example:

```json
{
  "format": 1,
  "id": "refund-rules-7f3a9c",
  "title": "Document the refund rules",
  "status": "in_progress",
  "order": 20,
  "brief": "Find which orders qualify for a refund today and write it down.",
  "notes": "Partial refunds are handled in a different service.",
  "agents": [
    { "kind": "worker", "id": "claude-20261221-101500", "label": "Refund research" }
  ],
  "files": [
    { "path": "refund-rules.md" },
    { "outcome": "01900000-0000-4000-8000-000000000001", "path": "orders.md" }
  ],
  "pullRequests": [{ "repository": "acme/shop", "number": 412 }],
  "createdAt": "2026-12-21T10:15:00.000Z"
}
```

| Field | Rule |
|---|---|
| `format` | Required, `1`. A higher number is a newer format (REQ-3.5). |
| `id` | Required. Lowercase letters, digits and single hyphens, at most 64 characters. Must equal the folder name. |
| `title` | Required, one line, at most 160 characters. |
| `status` | Required: `open`, `in_progress`, `blocked`, `done` or `cancelled`. |
| `order` | Optional number. Tasks sort by `order`, then `createdAt`, then `id`; tasks without `order` come last. |
| `brief`, `notes` | Optional Markdown, at most 20,000 characters each. |
| `agents` | Optional, at most 50. `kind` is `worker` or `workflow`. |
| `files` | Optional, at most 100. Relative paths under the same rules as other outcome files. |
| `pullRequests` | Optional, at most 20. |
| `createdAt` | Optional ISO time. Code60 sets it on tasks it creates. |

- Only `format`, `id`, `title` and `status` are required, so a person can write a record by hand.
- Code60 generates an id from the title plus six random hex characters. It uses lowercase only because some file systems ignore case.
- The schema is loose, so unknown fields survive a read and a write (REQ-1.7). New optional fields therefore do not raise the format (`VER-4.1.3`).
- The record stores links, not live state. The view looks up whether a pull request is open or an agent is working when it shows them.
- Nothing else in `tasks/<task-id>/` is reserved. Agents may keep a task's working files there.

### Reading and writing

New file `src/application/plugins/specs/task-files.ts`, next to `files.ts`. It uses `folderFor`, `readable` and the functions in `src/platform/capability-files.ts`, so path, link, ownership, size and credential checks stay as they are.

- **List.** Read the folders under `tasks/`, then each `task.json`. A folder without a `task.json` is not a task. A record that fails gets an entry with its folder name and the reason. Past 200 folders the result says how many were left out.
- **Read.** Return the record with its digest.
- **Create.** Create `tasks/<id>/` (writing a file does not create its folders today), then write with `expected: null`, which already refuses to replace an existing file. On an id collision, try again with new random characters.
- **Update.** The caller supplies the digest it read and only the fields to change. Code60 applies them to the parsed record and writes with that digest. On a mismatch it returns the current record and digest and writes nothing.
- **History.** Writes go through the same `code60_file_history` rows as other outcome files, so earlier versions can be read back.

`capabilityFiles` in `files.ts` validates the text when a write or move targets `tasks/<id>/task.json` (REQ-3.6). An external editor cannot be stopped from saving an invalid file, which is why REQ-3.4 exists.

Task files are not among the four documents whose digests reopen a draft (`readDocuments` in `documents.ts`), so REQ-6.1 needs no new code, only a test.

### Agent tool

One tool, `code60_tasks`, defined in `src/contracts/spec-tools.ts` with `kind: "spec"`:

| Action | Arguments | Result |
|---|---|---|
| `list` | `specId?` | Id, title, status, order, agents and pull requests of each task, and any unreadable ones |
| `read` | `specId?`, `taskId` | The whole record and its digest |
| `create` | `specId?`, `title`, and any optional field | The new record and its digest |
| `update` | `specId?`, `taskId`, `expected`, and the fields to change | The saved record and digest, or the current ones if it changed |

- An update replaces each list or text field it names. Omitted fields stay as they are.
- `specId` defaults to the chat's own outcome, taken from the session Code60 keeps (`session.spec`). `specCall` in `src/application/host-chat-tools.ts` does not pass it today, so the tool scope gains it. Chats without one must name it.
- As a `spec` tool it also reaches project chats, Relay and Custom Assistants, under the same project scoping as the other spec tools. Workers started from a chat do not get it.
- Factory workers and verifiers use `code60_capability_files`. Its description gains one sentence that names the `tasks/<task-id>/task.json` path.
- The tool offers no status rules beyond the five values. The Work Owner decides what the work is and when it is done.

### Work Owner instructions

Add one short paragraph to `SPEC_CHAT_TEMPLATE` in `src/contracts/spec-prompts.ts`: use tasks when the work has more than one piece or result, keep their status and links current, and remember that a task changes neither the approved requirements nor a running build. It should not require tasks for simple work.

This changes a catalogued prompt, and the new tool changes the spec tool descriptions (`context.spec-tools`). The three evals that cover them, `spec-chat`, `spec-assistant` and `relay-factory`, must be re-recorded (`EVAL-3.1.2`). Those are billed live runs.

### Pull request links

In `src/application/plugins/factory/host.ts`, once `openPullRequest` succeeds and the item is saved, call a new notice with the outcome, workflow id, repository and number. The specs host then:

1. lists the outcome's tasks;
2. picks those whose `agents` include that workflow;
3. adds the pull request to each unless it is already there, reading again and retrying up to three times if the file changed.

It runs after the delivery step is saved, and any failure is added to the item's `note`. A task linked to the build only after the pull request opened gets its link from the Work Owner.

The Factory never changes a task's status.

### Task view

- Add `tasks` to `SPEC_EXTRA_TABS` in `src/renderer/plugins/specs/spec-overview-model.ts`, before `files`.
- New component `src/renderer/plugins/specs/spec-tasks.tsx`: a table with Title, Status and Agents. Selecting a row shows the details in the same page scroll, with no nested scroll area.
- Unreadable records appear in the table with their reason and an **Open file** action.
- The empty state says: "No tasks. The Work Owner adds them when work has more than one part."
- While the tab is visible, read the list every 5 seconds. Stop when it is hidden. No file watcher is needed.
- The view is read-only. People change tasks by asking the Work Owner or editing the file.

### Bridge

Add a read-only `tasks` operation beside `files` in `src/bridge/plugins/specs.ts`, which returns the list, or one record with the state of its links.

### Versions, capabilities and docs

- Name the record format constant `TASK_RECORD_FORMAT` and register it in `src/contracts/versions.ts` under a new public `task-records` entry (`VER-1.1.1`, `VER-1.1.2`).
- `CAPABILITY_FOLDER_FORMAT` stays at 2: an older Code60 treats `tasks/` as ordinary files.
- Update the `specs` capability in `src/contracts/plugins/specs.ts` and `src/contracts/knowledge.ts`, then run `npm run generate:capabilities`.
- Update `knowledge/subsystems/factory-line-behaviour.md` and `knowledge/reference/faq/workspaces-and-storage.md`.

### Existing outcomes

No migration. An outcome starts with no tasks and works as it does today. A `tasks/` folder someone already made is read under these rules, and folders in it without a `task.json` are ignored.

### Risks

- **A Work Owner forgets to update tasks.** The list is then wrong. The prompt asks for it, and the eval checks it. Automatic status changes are left out because they would guess.
- **"Task" already has other meanings, on screen and in code.** The renaming work removes them on screen. New code uses `TaskRecord` and `task-records`; the board entry keeps `ProjectTask`.
- **Hand-edited files break.** One broken file never hides the others, and its reason and history are shown.

### Not in this spec

- Building tasks separately, in parallel or with their own pull requests.
- Renaming "capability", and "task" or "spec" where they mean an outcome, in what people and agents read today.
- Amending only the affected tasks of a build.
- Naming one responsible agent, reassigning a task and handing over its work.
- Reading pull request comments and sending them to an agent.
- Shared transcripts, validation evidence on a task, and an agent view.
- Sync between machines. Plain files with stable ids are chosen so that it can be added.
- Rebuilding a whole outcome when the project database is lost. REQ-3.3 covers the task list; the link from an outcome to its folder is still in the database.

---

## 4. Plan

Stages run one after another. Tasks in one stage can run at the same time, each in its own worktree.

### Stage 1: Record and storage

**T1 Record format and file access.** Requirements: REQ-1.1 to 1.7, 2.4, 3.1, 3.3 to 3.6, 6.1, 6.3.

Files: new `src/contracts/task-records.ts`, new `src/application/plugins/specs/task-files.ts`, `src/application/plugins/specs/files.ts`, `src/contracts/versions.ts`.

Check:
- a hand-written record with only the four required fields is listed;
- unknown fields survive an update;
- a stale digest changes nothing and returns the current record;
- invalid JSON, a wrong id, a newer format and a linked file each give one unreadable entry, and the other tasks still list;
- a new process with no task-related state lists the same tasks;
- editing a task leaves the approved revision, queue and active build unchanged;
- a credential is refused.

### Stage 2: Surfaces

**T2 Agent tool and Work Owner instructions.** Needs T1. Requirements: REQ-2.1 to 2.3, 2.5, 2.6, 4.1 to 4.3, 6.2.

Files: `src/contracts/spec-tools.ts`, `src/application/plugins/specs/host.ts`, `src/application/host-chat-tools.ts`, `src/contracts/spec-prompts.ts`, `src/contracts/prompt-evals.ts`, `scripts/evaluate-spec-chat.mjs` and its cases, and the records of the three evals above.

Check:
- a Work Owner call without `specId` uses its own outcome, and another chat's is refused with what to supply;
- create, update and cancel work in Draft, Active and Done;
- a build worker edits a record through the files tool;
- eval cases: the Work Owner makes separate tasks for an investigation and a code change, finishes the investigation without a pull request, and makes no tasks for a single small change.

**T3 Pull request links.** Needs T1. Requirements: REQ-4.4, 4.5.

Files: `src/application/plugins/factory/host.ts`, `src/application/plugins/index.ts`, `src/application/plugins/specs/task-files.ts`.

Check:
- a linked build's pull request is added once, also when the step is repeated after a restart;
- a concurrent edit to the record is kept;
- an unreadable record does not stop delivery and adds the reason to the build's note.

**T4 Tasks tab.** Needs T1. Requirements: REQ-3.2, 4.6, 5.1 to 5.3.

Files: `src/bridge/plugins/specs.ts`, `src/application/plugins/specs/host.ts` (read operation only), new `src/renderer/plugins/specs/spec-tasks.tsx`, `spec-overview-model.ts`, `specs-page.tsx`, `specs-api.ts`.

Check:
- every status is listed, with unreadable records shown and openable;
- an external edit appears within 5 seconds while the tab is open, and polling stops when it is hidden;
- broken links show as unavailable;
- the page keeps one scroll area.

T2 and T4 both touch `specs/host.ts`. Land T2 first, or do them in one worktree.

### Stage 3: Docs and end to end

**T5 Docs and full check.** Needs T2 to T4.

Check:
- `npm run generate:capabilities`, `npm run kb:check` and `npm run check` pass;
- in one end-to-end test, a Work Owner creates two tasks, one finishes with a document and the other gets the build's pull request, and both are still listed after a restart.

---

## Decisions to confirm

1. **No index.** Read the folder every time instead of keeping a database copy. Recommended: it is simpler and cannot go stale.
2. **Read-only view.** People change tasks through the Work Owner or the file in this version. Recommended, with editing in the view as a follow-up if you miss it.
3. **Status is the Work Owner's call.** A merged pull request does not mark its task done. Recommended, because one task may need more than one pull request.
4. **Cancel, never delete.** Agents cannot delete a task with the task tool. A person can delete the folder. Recommended.
5. **Eval runs.** T2 needs three billed live eval runs. They need your approval before they start.
