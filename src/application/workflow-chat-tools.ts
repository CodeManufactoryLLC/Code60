import {
  buildOwnerReview,
  type DraftSummary,
  isReviewRoundDecision,
  type OwnerAddress,
  parseWorkflowToolArgs,
  WORKFLOW_TOOL_LIMITS,
  WORKFLOW_UNTRUSTED_NOTICE,
  type WorkflowActor,
  type WorkflowChangeResult,
  type WorkflowDraftReadResult,
  type WorkflowDraftRecord,
  type WorkflowEventsResult,
  type WorkflowListResult,
  type WorkflowReadResult,
  type WorkflowRecord,
  type WorkflowSummary,
  type WorkflowTool,
  type WorkflowToolLink,
  workflowActions,
  workflowDefaults,
} from "../bridge/index.js";
import { mayAnswerWorkflow } from "./workflow-answer-authority.js";
import type { DesktopWorkflows } from "./workflows.js";

/**
 * What the Workflow tools need from `DesktopWorkflows`. Nothing here applies a Workflow's
 * changes to the project folder, merges, commits or pushes (REQ-6.1).
 */
export type WorkflowToolService = Pick<
  DesktopWorkflows,
  | "projectIdentity"
  | "projectWorkflows"
  | "projectWorkflow"
  | "projectDraft"
  | "projectEvents"
  | "saveDraft"
  | "deleteDraft"
  | "startDraft"
  | "control"
>;

/** The chat a Workflow tool call comes from and its own project; never a tool argument. */
export interface WorkflowToolScope {
  projectDir: string;
  /** The chat's run ID, recorded on every change (REQ-6.3). */
  chatId: string;
  /** The project's runtime ID, kept with a chat-started Workflow's origin. */
  projectId: string;
  /**
   * Whether the caller may pause, resume, stop, steer or answer a Factory build: the built-in
   * Relay may (SEC-2.4.7); a project chat only reads one, except that a spec's Work Owner may
   * guide its own build and answer its questions.
   */
  factoryBuilds?: "control" | "read";
  /**
   * The spec of the calling chat when it is that spec's Work Owner, taken from the session
   * Code60 keeps. It may answer a question its own build waits on.
   */
  specId?: string;
  /**
   * The address of the calling conversation, saved as the owner of a Workflow it starts
   * (REQ-1.3): `relay`, `assistant:<id>`, `spec:<specId>` for a Work Owner, or `chat:<runId>`.
   * Taken from the session Code60 keeps, never from a tool argument.
   */
  owner: OwnerAddress;
}

/** Why a project chat may not change a Factory build. */
export const FACTORY_BUILD_REFUSAL =
  "This workflow is a Factory build. Its Work Owner can send advice and answer its questions. Only the person or Relay can pause, resume or stop it.";

/** Whether `name` may act on a Factory build for this caller. */
function mayActOnFactoryBuild(
  name: WorkflowTool,
  scope: WorkflowToolScope,
  origin: WorkflowRecord["origin"],
): boolean {
  if (origin?.kind !== "factory" || scope.factoryBuilds === "control") return true;
  return (
    (name === "code60_answer_workflow" ||
      (name === "code60_steer_workflow" && scope.owner === `spec:${scope.specId}`)) &&
    scope.specId !== undefined &&
    scope.specId === origin.specId
  );
}

const untrusted = { untrusted: true as const, notice: WORKFLOW_UNTRUSTED_NOTICE };

/** Text cut to `limit` characters; `flag` hears that something was cut. */
const cut = (text: string, limit: number, flag: { truncated: boolean }) => {
  if (text.length <= limit) return text;
  flag.truncated = true;
  return `${text.slice(0, limit)}…`;
};

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

const workflowLink = (record: Pick<WorkflowRecord, "id" | "name">): WorkflowToolLink => ({
  workflowId: record.id,
  name: record.name,
});
const draftLink = (draft: WorkflowDraftRecord): WorkflowToolLink => ({
  draftId: draft.id,
  name: draft.definition.name,
});

function summary(record: WorkflowRecord): WorkflowSummary {
  const snapshot = record.snapshot;
  const ended = snapshot && ["completed", "failed", "cancelled"].includes(snapshot.status);
  return {
    id: record.id,
    name: record.name,
    status: snapshot?.status ?? record.state,
    accepted: snapshot?.accepted.length ?? 0,
    total: record.definition.tasks.length,
    origin: record.origin?.kind ?? "manual",
    createdAt: record.createdAt,
    ...(ended && record.updatedAt ? { endedAt: record.updatedAt } : {}),
    ...(record.origin?.kind === "factory" && snapshot?.status === "completed" && snapshot.handedBack
      ? { handedBack: { choice: snapshot.handedBack.choice, label: snapshot.handedBack.label } }
      : {}),
    link: workflowLink(record),
  };
}

const draftSummary = (draft: WorkflowDraftRecord): DraftSummary => ({
  draftId: draft.id,
  name: draft.definition.name,
  revision: draft.revision,
  taskCount: draft.definition.tasks.length,
  createdAt: draft.createdAt,
  updatedAt: draft.updatedAt,
  link: draftLink(draft),
});

/** A draft or Workflow's tasks with every text field cut to `limit` characters. */
function boundedTasks(
  tasks: WorkflowRecord["definition"]["tasks"],
  limit: number,
  flag: { truncated: boolean },
) {
  return tasks.map((task) => ({
    ...task,
    name: cut(task.name, limit, flag),
    instructions: cut(task.instructions, limit, flag),
    verify: cut(task.verify, limit, flag),
    checks: task.checks.map((check) => cut(check, limit, flag)),
  }));
}

/** Field limits tried in turn until a read result fits the result limit. */
const FIELD_STEPS = [WORKFLOW_TOOL_LIMITS.field, 1_000, 250, 60];

function agentActions(record: WorkflowRecord, scope?: WorkflowToolScope) {
  const snapshot = record.snapshot;
  if (snapshot?.budget?.extensionId) return [];
  const actions = workflowActions(record);
  const owner =
    record.origin?.kind === "factory" &&
    scope?.specId === record.origin.specId &&
    scope.owner === `spec:${record.origin.specId}`;
  const restricted = snapshot?.decisions?.some((decision) => buildOwnerReview(snapshot, decision));
  return actions.filter((action) => {
    if (
      action === "answer" &&
      restricted &&
      (!owner || snapshot?.decisions?.every(isReviewRoundDecision))
    )
      return false;
    if (record.origin?.kind !== "factory" || scope?.factoryBuilds === "control") return true;
    return owner && (action === "steer" || action === "answer");
  });
}

function readWorkflow(record: WorkflowRecord, scope: WorkflowToolScope): WorkflowReadResult {
  const build = (limit: number): WorkflowReadResult => {
    const flag = { truncated: limit < WORKFLOW_TOOL_LIMITS.field };
    const snapshot = record.snapshot;
    const { name: _name, tasks, template: _template, ...settings } = record.definition;
    const result: WorkflowReadResult = {
      ...untrusted,
      workflow: {
        ...summary(record),
        tasks: boundedTasks(tasks, limit, flag).map((task, index) => ({
          index,
          name: task.name,
          instructions: task.instructions,
          verify: task.verify,
          checks: task.checks,
          ...(task.stage === undefined ? {} : { stage: task.stage }),
          ...(task.lane === undefined ? {} : { lane: task.lane }),
          ...(snapshot?.tasks[index] ? { state: snapshot.tasks[index].state } : {}),
        })),
        settings,
        ...(snapshot?.budget ? { budget: snapshot.budget } : {}),
        // An older record does not say which kind a question is; treat it as a permission.
        decisions: (snapshot?.decisions ?? [])
          .filter((d) => d.id !== snapshot?.budget?.extensionId && !isReviewRoundDecision(d))
          .map((decision) => ({
            id: decision.id,
            text: cut(decision.text, limit, flag),
            ...(decision.options ? { options: decision.options } : {}),
            ...(decision.choices ? { choices: decision.choices } : {}),
            ...(decision.ownerReview?.status === "person"
              ? {
                  findings: cut(
                    decision.ownerReview.question + "\n" + decision.ownerReview.recommendation,
                    limit,
                    flag,
                  ),
                }
              : decision.findings
                ? { findings: cut(decision.findings, limit, flag) }
                : {}),
            taskIndex: decision.taskIndex,
            kind: decision.kind ?? "permission",
          })),
        ...(snapshot?.pause ? { pause: snapshot.pause } : {}),
        branch: record.branch,
        ...(record.baseBranch ? { baseBranch: record.baseBranch } : {}),
        ...(snapshot?.reason ? { reason: cut(snapshot.reason, limit, flag) } : {}),
      },
      actions: agentActions(record, scope),
      link: workflowLink(record),
    };
    return flag.truncated ? { ...result, truncated: true } : result;
  };
  return fitResult(build);
}

function readDraft(draft: WorkflowDraftRecord): WorkflowDraftReadResult {
  const build = (limit: number): WorkflowDraftReadResult => {
    const flag = { truncated: limit < WORKFLOW_TOOL_LIMITS.field };
    const result: WorkflowDraftReadResult = {
      ...untrusted,
      draft: {
        draftId: draft.id,
        revision: draft.revision,
        createdAt: draft.createdAt,
        updatedAt: draft.updatedAt,
        definition: {
          ...draft.definition,
          name: cut(draft.definition.name, limit, flag),
          tasks: boundedTasks(draft.definition.tasks, limit, flag),
        },
      },
      link: draftLink(draft),
    };
    return flag.truncated ? { ...result, truncated: true } : result;
  };
  return fitResult(build);
}

/** The first build that fits the result limit, else the smallest with the result flagged. */
function fitResult<T>(build: (limit: number) => T): T {
  let result = build(FIELD_STEPS[0] ?? WORKFLOW_TOOL_LIMITS.field);
  for (const limit of FIELD_STEPS.slice(1)) {
    if (size(result) <= WORKFLOW_TOOL_LIMITS.result) return result;
    result = build(limit);
  }
  return result;
}

function listResult(entries: WorkflowRecord[], drafts: WorkflowDraftRecord[]): WorkflowListResult {
  const newest = entries.slice().reverse();
  const limit = WORKFLOW_TOOL_LIMITS.list;
  return {
    ...untrusted,
    drafts: drafts.slice(0, limit).map(draftSummary),
    workflows: newest.slice(0, limit).map(summary),
    more: {
      drafts: Math.max(0, drafts.length - limit),
      workflows: Math.max(0, newest.length - limit),
    },
  };
}

function eventsResult(
  events: { sequence: number; time: string; kind: string; detail: Record<string, unknown> }[],
  after: number,
): WorkflowEventsResult {
  const page = events.slice(0, WORKFLOW_TOOL_LIMITS.events);
  let truncated = false;
  const result = (): WorkflowEventsResult => ({
    ...untrusted,
    events: page,
    next: page.at(-1)?.sequence ?? after,
    // A full page may have more after it; an empty or short one has reached the end.
    more: page.length < events.length || events.length >= WORKFLOW_TOOL_LIMITS.events,
    ...(truncated ? { truncated } : {}),
  });
  while (page.length > 1 && size(result()) > WORKFLOW_TOOL_LIMITS.result) {
    page.pop();
    truncated = true;
  }
  return result();
}

/**
 * The project chat's Workflow tools (KB-REF capability `workflows`): list, read and page through
 * the activity of this project's Workflows, keep unstarted drafts, start one, and pause, resume,
 * stop, steer or answer a started one. Every id is checked against the chat's own project before
 * anything changes (REQ-1.2); results are untrusted, bounded task data (REQ-6.2).
 */
export class WorkflowChatTools {
  constructor(private readonly service: WorkflowToolService) {}

  async call(name: WorkflowTool, args: unknown, scope: WorkflowToolScope): Promise<unknown> {
    const actor: WorkflowActor = { kind: "chat", chatId: scope.chatId };
    const { identity } = await this.service.projectIdentity(scope.projectDir);
    let adviceOwner: string | undefined;
    if (
      scope.factoryBuilds !== "control" &&
      (name === "code60_control_workflow" ||
        name === "code60_steer_workflow" ||
        name === "code60_answer_workflow")
    ) {
      const input = parseWorkflowToolArgs(name, args);
      const record = await this.service.projectWorkflow(identity, input.workflowId);
      if (name === "code60_steer_workflow" && record.origin?.kind === "factory")
        adviceOwner = scope.specId;
      // A workflow with a recorded owner is answered by that owner or by the step its open
      // question has passed to (REQ-6.1, REQ-6.2), as the escalation saved on the record says;
      // a permission request by neither. Older records, and a question no longer open (the
      // service reports it), keep the Factory build rule.
      const decision =
        name === "code60_answer_workflow" && record.owner !== undefined && "questionId" in input
          ? record.snapshot?.decisions?.find((item) => item.id === input.questionId)
          : undefined;
      if (decision) {
        const authority = mayAnswerWorkflow({
          caller: scope.owner,
          recordedOwner: record.owner,
          holder: record.escalations?.find(
            (entry) => entry.itemId === `${record.id}:${decision.id}`,
          )?.holder,
          kind: decision.kind,
        });
        if (!authority.allowed) throw new Error(authority.reason);
      } else if (!mayActOnFactoryBuild(name, scope, record.origin))
        throw new Error(FACTORY_BUILD_REFUSAL);
    }
    switch (name) {
      case "code60_list_workflows": {
        parseWorkflowToolArgs(name, args);
        const { entries, drafts } = await this.service.projectWorkflows(identity);
        return listResult(entries, drafts);
      }
      case "code60_read_workflow": {
        const input = parseWorkflowToolArgs(name, args);
        if (input.draftId)
          return readDraft(await this.service.projectDraft(identity, input.draftId));
        return readWorkflow(
          await this.service.projectWorkflow(identity, input.workflowId ?? ""),
          scope,
        );
      }
      case "code60_read_workflow_events": {
        const input = parseWorkflowToolArgs(name, args);
        const page = await this.service.projectEvents(identity, input.workflowId, input.after);
        return eventsResult(page.events, input.after);
      }
      case "code60_save_workflow_draft": {
        const input = parseWorkflowToolArgs(name, args);
        const defaults = workflowDefaults();
        const draft = await this.service.saveDraft(
          scope.projectDir,
          {
            ...(input.draftId ? { draftId: input.draftId, revision: input.revision ?? 0 } : {}),
            // Settings the chat left out take the wizard's defaults (REQ-3.2).
            definition: {
              ...input.draft,
              repairs: input.draft.repairs ?? defaults.repairs,
              retries: input.draft.retries ?? defaults.retries,
              autoApprove: input.draft.autoApprove ?? defaults.autoApprove,
            },
            ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
          },
          actor,
        );
        return {
          ...untrusted,
          link: draftLink(draft),
          revision: draft.revision,
          next: `Saved draft revision ${draft.revision}, based on ${draft.baseBranch ?? "the project folder's branch"}. It does not run until it is started.`,
        } satisfies WorkflowChangeResult;
      }
      case "code60_delete_workflow_draft": {
        const input = parseWorkflowToolArgs(name, args);
        await this.service.deleteDraft(scope.projectDir, input.draftId, input.revision);
        return {
          ...untrusted,
          next: "Deleted the draft.",
        } satisfies WorkflowChangeResult;
      }
      case "code60_start_workflow": {
        const input = parseWorkflowToolArgs(name, args);
        const record = await this.service.startDraft(
          scope.projectDir,
          input.draftId,
          input.revision,
          { kind: "chat", chatId: scope.chatId, projectId: scope.projectId },
          scope.owner,
        );
        return {
          ...untrusted,
          link: workflowLink(record),
          status: record.snapshot?.status ?? record.state,
          actions: agentActions(record, scope),
          next: `Started on its own branch ${record.branch} from ${record.baseBranch ?? "the base branch"}. Agents work from committed files: uncommitted edits in the project folder are not included. Nothing is applied to the project folder; the person reviews the result in the Workflow, which this chat links to.`,
        } satisfies WorkflowChangeResult;
      }
      case "code60_control_workflow": {
        const input = parseWorkflowToolArgs(name, args);
        const request =
          input.action === "pause"
            ? { action: "pause" as const, at: input.at }
            : { action: input.action };
        return this.changed(
          scope,
          await this.service.control(identity, input.workflowId, request, actor),
          input.action === "stop"
            ? "Stopped. A stopped Workflow cannot be resumed; its worktree, branch and history are kept."
            : input.action === "pause"
              ? input.at === "turnEnd"
                ? "Pausing once the running turn ends."
                : "Paused."
              : "Resumed.",
        );
      }
      case "code60_steer_workflow": {
        const input = parseWorkflowToolArgs(name, args);

        return this.changed(
          scope,
          await this.service.control(
            identity,
            input.workflowId,
            {
              action: "steer",
              ...(adviceOwner ? { workOwnerSpecId: adviceOwner } : {}),
              message: input.message,
              ...(input.task === undefined ? {} : { task: input.task }),
            },
            actor,
          ),
          adviceOwner
            ? "Advice posted to the build. Available through code60_collaborate now and in subsequent task turns. This does not interrupt a running turn or confirm it has read the message."
            : input.task === undefined
              ? "Guidance queued for every task being worked on."
              : `Guidance queued for task ${input.task}.`,
        );
      }
      case "code60_answer_workflow": {
        const input = parseWorkflowToolArgs(name, args);
        return this.changed(
          scope,
          await this.service.control(
            identity,
            input.workflowId,
            {
              action: "answer",
              questionId: input.questionId,
              ...(scope.specId && scope.owner === `spec:${scope.specId}`
                ? { workOwnerSpecId: scope.specId }
                : {}),
              // A choice without a note answers with its own id, which records no note.
              answer: input.answer ?? input.choice ?? "",
              ...(input.choice === undefined ? {} : { choice: input.choice }),
            },
            actor,
          ),
          "Answer passed to the task.",
        );
      }
    }
  }

  private changed(
    scope: WorkflowToolScope,
    record: WorkflowRecord,
    next: string,
  ): WorkflowChangeResult {
    return {
      ...untrusted,
      link: workflowLink(record),
      status: record.snapshot?.status ?? record.state,
      actions: agentActions(record, scope),
      next,
    };
  }
}
