import type { PauseAt } from "./kernel/index.js";
import type { RunRecord } from "./types.js";
import {
  type Accepted,
  activeSlots,
  barrierStage,
  formatRetries,
  isTerminal,
  isWorking,
  newSlot,
  type PlanTask,
  pausedSlots,
  type Question,
  type Role,
  readySlots,
  retriesAllowed,
  retryStep,
  reuseVerifier,
  type Status,
  type StoredRun,
  type TaskSlot,
} from "./workflow-state.js";

/**
 * The workflow state machine. `transition` is the only code that moves a workflow or one of its
 * tasks from one state to another: it takes the workflow as it is and one named event, and
 * changes the workflow to what it is after the event. It starts no agent, runs no Git command,
 * writes no file and reads no clock, so every transition can be tested on plain data.
 *
 * It changes the workflow in place, because the engine finds a task's live sessions by the
 * task's own object.
 */

/**
 * Thrown for an event of the workflow's own work (a task starting, a reply, a verdict) once the
 * workflow may not work any more: it is paused or over. The work that sent the event stops
 * there, so work that outlives a pause or a cancel cannot change the workflow.
 */
export class WorkflowHalted extends Error {
  constructor() {
    super("The workflow stopped before this step.");
    this.name = "WorkflowHalted";
  }
}

export interface TransitionContext {
  /** The time of the event, as an ISO string. */
  now: string;
  /** True when a loop is working on this task now. */
  busy(slot: TaskSlot): boolean;
}

/** Events of the workflow's own work. Refused with `WorkflowHalted` unless the workflow may work. */
type WorkEvent =
  /** A task that was not started is now being worked on. */
  | { type: "task_started"; slot: TaskSlot; briefing?: string; roundBase?: string }
  /** A reply could not be read. Result: `again` (the role is asked again) or `spent`. */
  | { type: "reply_unreadable"; slot: TaskSlot; feedback: string }
  /** A reply could be read. */
  | { type: "reply_read"; slot: TaskSlot }
  /**
   * A turn stopped at a limit of the agent. Result: `continue` (the same session is told to go
   * on) or `spent` when the attempt has used its automatic continues.
   */
  | { type: "turn_limited"; slot: TaskSlot }
  | { type: "worker_changed"; slot: TaskSlot; reason: string }
  /** Nobody attends and an agent asked. Result: `decide` (it decides itself) or `spent`. */
  | { type: "decided_unattended"; slot: TaskSlot; limit: number }
  /** A task asks the person a question or for a permission. */
  | { type: "asked"; slot: TaskSlot; question: Question; kind: "scope" | "permission" }
  /** The agent withdrew the permission request the task was showing. */
  | { type: "permission_withdrawn"; slot: TaskSlot }
  /** The worker handed in its work; the verifier is next. */
  | { type: "submitted"; slot: TaskSlot; candidate: { summary: string; revision: string } }
  /** The work goes back to the worker. Result: `repair`, or `spent` when no repair is left. */
  | { type: "repair"; slot: TaskSlot; reason: string; question?: Question }
  /** The coordinator resolved a merge conflict; the verifier checks the merged work again. */
  | {
      type: "conflict_resolved";
      slot: TaskSlot;
      candidate: { summary: string; revision: string };
      feedback: string;
    }
  /** The verifier accepted the task. The workflow completes when it was the last one. */
  | { type: "task_accepted"; slot: TaskSlot; accepted: Accepted }
  /**
   * The task's attempt ended. Result: `retry` (a fresh session takes over) or `asked` (its
   * retries are used up, so the task asks the person for more).
   */
  | { type: "attempt_ended"; slot: TaskSlot; reason: string; proposal?: string; questionId: string }
  /** The coordinator's proposal is added to a failure that is already recorded. */
  | { type: "proposal_noted"; slot: TaskSlot; note: string }
  /** A limit was raised without the person: a task's retries, or the workflow's minutes. */
  | { type: "limit_raised"; limit: "retries"; slot: TaskSlot; added: number }
  | { type: "limit_raised"; limit: "time"; added: number }
  /** The coordinator's check of a stage passed. */
  | { type: "stage_checked"; stage: number }
  /** The coordinator's check of a stage sent one accepted task back. */
  | { type: "stage_repair"; stage: number; slot: TaskSlot; task: PlanTask; feedback: string }
  /** The check of a stage did not pass and no repair is left: the person is asked. */
  | { type: "stage_asked"; stage: number; question: Question }
  /** Every task is accepted and the last stage is checked. */
  | { type: "completed" }
  /** A task failed for good and nothing else can be worked on. */
  | { type: "failed"; reason: string };

/** Events of the person and of the engine around the work. Each names the state it needs. */
type ControlEvent =
  /** A session of a task (or of the coordinator) started or was restored. */
  | {
      type: "session_started";
      slot: TaskSlot;
      role: Role;
      session: string;
      child: string;
      /** Lines the next turn is told, such as that the earlier session could not be restored. */
      notes: readonly string[];
      /** The resume notice was among the notes, so it is not given again. */
      toldOfResume: boolean;
    }
  /** Sets `running` or `needs_input` from the tasks. Result: whether the status changed. */
  | { type: "settled" }
  /** The coordinator is asked for a decision; each is its own attempt for automatic continues. */
  | { type: "decision_started"; slot: TaskSlot }
  | { type: "amendment_pending"; id: string }
  | { type: "amendment_decided"; id: string; tasks?: PlanTask[]; revision: number }
  | { type: "pause_requested"; at: PauseAt }
  /** The agents are stopped. `baselines` holds each paused task's snapshot, when one was taken. */
  | { type: "paused"; turnCutShort: boolean; baselines: ReadonlyMap<TaskSlot, string | undefined> }
  /** The person resumed. `changed` holds the files that changed in each task's workspace. */
  | { type: "resumed"; changed: ReadonlyMap<TaskSlot, readonly string[] | undefined> }
  | { type: "cancelled" }
  /** The engine pauses the workflow for a question of its own. */
  | { type: "held"; kind: "time" | "provider"; question: Question }
  /**
   * The person answered the engine's question, or resumed past it. A question with choices
   * records a choice, the first one when none is named, and the note given with it.
   */
  | { type: "released"; answer: string; choice?: string; note?: string }
  /** A step taken with a completed workflow's work stopped, and the person is asked. */
  | { type: "delivery_held"; question: Question }
  /** Where a stopped step's question stands with the build's Work Owner. */
  | { type: "delivery_review"; ownerReview: NonNullable<Question["ownerReview"]> }
  /** A completed workflow is given more tasks. */
  | { type: "extended"; tasks: readonly PlanTask[]; rotate?: boolean }
  /** The person lets a stage pass whose check did not. */
  | { type: "barrier_answered"; answer: string }
  /** The person answered a task's question. `held` is true for a permission the agent waits on. */
  | {
      type: "question_answered";
      slot: TaskSlot;
      answer: string;
      held: boolean;
      workOwner?: boolean;
    }
  /**
   * The workflow was loaded after a restart. Result: what became of it, and the tasks that go
   * on in fresh sessions.
   */
  | { type: "reloaded"; pause: NonNullable<RunRecord["pause"]>; notice: string };

export type WorkflowTransition = WorkEvent | ControlEvent;

/** What became of a workflow loaded after a restart. */
interface Reloaded {
  /** `paused`: it was pausing and is now paused. `kept`: it stays paused. `resumed`: it goes on. */
  outcome: "paused" | "kept" | "resumed";
  /** The tasks that go on in fresh sessions. */
  slots: TaskSlot[];
}

interface Results {
  reply_unreadable: "again" | "spent";
  turn_limited: "continue" | "spent";
  decided_unattended: "decide" | "spent";
  repair: "repair" | "spent";
  attempt_ended: "retry" | "asked";
  settled: boolean;
  reloaded: Reloaded;
}
type Result<T extends WorkflowTransition["type"]> = T extends keyof Results
  ? Results[T]
  : undefined;

type Draft<T> = { -readonly [K in keyof T]: T[K] };
/** The same object, with its state fields open for the change a transition makes. */
const edit = <T extends object>(value: T): Draft<T> => value;

const WORK: ReadonlySet<WorkflowTransition["type"]> = new Set<WorkEvent["type"]>([
  "task_started",
  "reply_unreadable",
  "reply_read",
  "turn_limited",
  "worker_changed",
  "decided_unattended",
  "asked",
  "permission_withdrawn",
  "submitted",
  "repair",
  "conflict_resolved",
  "task_accepted",
  "attempt_ended",
  "proposal_noted",
  "limit_raised",
  "stage_checked",
  "stage_repair",
  "stage_asked",
  "completed",
  "failed",
]);

/** A transition the workflow's state does not allow: a defect in the caller, never an agent's doing. */
function refuse(event: WorkflowTransition, why: string): never {
  throw new TypeError(`Workflow transition ${event.type} is not allowed: ${why}`);
}

function setStatus(run: StoredRun, status: Status, ctx: TransitionContext): void {
  const draft = edit(run);
  draft.status = status;
  if (isTerminal(status)) {
    draft.endedAt ??= ctx.now;
    delete draft.pauseAt;
  }
}

/**
 * Sets `running` or `needs_input` from the tasks: the workflow needs input only when a task
 * waits for an answer and no other task is being worked on or could start.
 */
function settle(run: StoredRun, ctx: TransitionContext): boolean {
  if (!isWorking(run.status)) return false;
  const progressing = run.slots.some((slot) => ctx.busy(slot) && !slot.question);
  const waiting = run.slots.some((slot) => slot.question) || run.barrier?.question !== undefined;
  const next: Status =
    !progressing && waiting && readySlots(run).length === 0 ? "needs_input" : "running";
  if (next === run.status) return false;
  setStatus(run, next, ctx);
  return true;
}

function withdrawPermission(slot: TaskSlot): void {
  if (slot.questionKind === "permission" || slot.question?.options) {
    const draft = edit(slot);
    delete draft.question;
    delete draft.questionKind;
  }
}

/** Forgets the task's sessions and its candidate; the task starts again with its worker. */
function retire(slot: TaskSlot): void {
  const draft = edit(slot);
  delete draft.worker;
  delete draft.verifier;
  delete draft.childRuns;
  delete draft.resumed;
  delete draft.candidate;
  draft.phase = "worker";
  draft.formatErrors = 0;
}

function dropVerifier(slot: TaskSlot): void {
  const draft = edit(slot);
  delete draft.verifier;
  if (draft.childRuns?.verifier === undefined) return;
  const rest = { ...draft.childRuns };
  delete rest.verifier;
  draft.childRuns = rest;
}

/** Puts a task back to not started, keeping only what `keep` names. */
function reset(slot: TaskSlot, keep: Partial<TaskSlot>): void {
  Object.assign(slot, newSlot(), keep);
}

/**
 * Applies one event to a workflow. An event of the workflow's own work is refused with
 * `WorkflowHalted` while the workflow may not work; an event its state does not allow is refused
 * with a `TypeError`. Nothing is changed by a refused event.
 */
export function transition<E extends WorkflowTransition>(
  run: StoredRun,
  event: E,
  ctx: TransitionContext,
): Result<E["type"]> {
  // A workflow that is pausing still finishes the step it is in; it starts nothing new.
  if (WORK.has(event.type) && !isWorking(run.status) && run.status !== "pausing")
    throw new WorkflowHalted();
  return apply(run, event, ctx) as Result<E["type"]>;
}

function apply(run: StoredRun, event: WorkflowTransition, ctx: TransitionContext): unknown {
  const draft = edit(run);
  switch (event.type) {
    case "task_started": {
      if (event.slot.state !== "pending") refuse(event, `the task is ${event.slot.state}`);
      const slot = edit(event.slot);
      if (event.roundBase !== undefined) slot.roundBase = event.roundBase;
      if (event.briefing !== undefined) slot.briefing = event.briefing;
      slot.state = "active";
      return undefined;
    }
    case "session_started": {
      const slot = edit(event.slot);
      slot[event.role] = event.session;
      slot.childRuns = { ...slot.childRuns, [event.role]: event.child };
      for (const note of event.notes) slot.feedback += `\n${note}`;
      if (event.toldOfResume) delete slot.resumed;
      return undefined;
    }
    case "reply_unreadable": {
      if (!run.agentTime && event.slot.formatErrors >= formatRetries(run.plan)) return "spent";
      const slot = edit(event.slot);
      slot.formatErrors++;
      slot.feedback = event.feedback;
      return "again";
    }
    case "reply_read": {
      edit(event.slot).formatErrors = 0;
      return undefined;
    }
    case "worker_changed": {
      draft.workerChange = event.reason;
      const slot = edit(event.slot);
      delete slot.worker;
      if (slot.childRuns) delete slot.childRuns.worker;
      slot.generation++;
      return undefined;
    }
    case "turn_limited": {
      if (!run.agentTime && event.slot.autoContinues >= run.plan.autoContinues) return "spent";
      edit(event.slot).autoContinues++;
      return "continue";
    }
    case "decision_started": {
      edit(event.slot).autoContinues = 0;
      return undefined;
    }
    case "decided_unattended": {
      const asked = (event.slot.unattendedQuestions ?? 0) + 1;
      edit(event.slot).unattendedQuestions = asked;
      return !run.agentTime && asked > event.limit ? "spent" : "decide";
    }
    case "asked": {
      const slot = edit(event.slot);
      slot.question = event.question;
      slot.questionKind = event.kind;
      settle(run, ctx);
      return undefined;
    }
    case "permission_withdrawn": {
      withdrawPermission(event.slot);
      settle(run, ctx);
      return undefined;
    }
    case "submitted": {
      const slot = edit(event.slot);
      if (slot.roundBase && slot.candidate) slot.roundBase = slot.candidate.revision;
      slot.candidate = event.candidate;
      if (!reuseVerifier(run)) dropVerifier(event.slot);
      slot.phase = "verifier";
      slot.feedback = "";
      return undefined;
    }
    case "repair": {
      if (!run.agentTime && event.slot.repairsUsed >= run.plan.repairs) return "spent";
      const slot = edit(event.slot);
      slot.repairsUsed++;
      draft.attempts = [...run.attempts, event.reason];
      slot.feedback = event.reason;
      slot.phase = "worker";
      if (!reuseVerifier(run)) dropVerifier(event.slot);
      if (event.question) {
        slot.question = event.question;
        slot.questionKind = "rounds";
        settle(run, ctx);
      }
      return "repair";
    }
    case "conflict_resolved": {
      const slot = edit(event.slot);
      if (slot.roundBase && slot.candidate) slot.roundBase = slot.candidate.revision;
      slot.candidate = event.candidate;
      slot.feedback = event.feedback;
      return undefined;
    }
    case "task_accepted": {
      draft.accepted = [...run.accepted, event.accepted];
      reset(event.slot, { state: "accepted" });
      const slot = edit(event.slot);
      if (!run.agentTime) delete slot.worker;
      delete slot.verifier;
      delete slot.childRuns;
      delete slot.resumed;
      delete slot.roundBase;
      delete slot.candidate;
      delete slot.briefing;
      delete slot.unattendedQuestions;
      if (run.slots.every((other) => other.state === "accepted") && barrierStage(run) === undefined)
        setStatus(run, "completed", ctx);
      return undefined;
    }
    case "attempt_ended": {
      const slot = edit(event.slot);
      draft.attempts = [...run.attempts, event.reason];
      retire(event.slot);
      slot.repairsUsed = 0;
      slot.autoContinues = 0;
      delete slot.question;
      delete slot.questionKind;
      delete slot.retryQuestion;
      slot.feedback = `${event.reason} Inspect existing work before continuing.`;
      if (slot.generation >= retriesAllowed(run, event.slot)) {
        // No workflow fails over a limit: the task asks the person for more retries.
        const more = retryStep(run.plan);
        const name = run.plan.tasks[run.slots.indexOf(event.slot)]?.name ?? "A task";
        const tries = (count: number) => `${count} ${count === 1 ? "try" : "tries"}`;
        // One line each: what happened, why, the coordinator's view, and what an answer does.
        slot.question = {
          id: event.questionId,
          text: [
            `${name} did not finish after ${tries(slot.generation + 1)}.`,
            // The reason may be as long as a snapshot text allows; the question keeps its start.
            `Why: ${event.reason.slice(0, 4_096)}`,
            ...(event.proposal === undefined ? [] : [`Coordinator: ${event.proposal}`]),
            `Answer to give it ${more} more ${more === 1 ? "try" : "tries"}, or stop the workflow.`,
          ].join("\n"),
        };
        slot.retryQuestion = event.questionId;
        settle(run, ctx);
        return "asked";
      }
      slot.generation++;
      if (run.status === "needs_input") setStatus(run, "running", ctx);
      return "retry";
    }
    case "proposal_noted": {
      if (event.slot.state === "failed")
        edit(event.slot).failure = `${event.slot.failure ?? ""}${event.note}`;
      else if (run.status === "failed") draft.failure = `${run.failure ?? ""}${event.note}`;
      return undefined;
    }
    case "limit_raised": {
      if (event.limit === "time") draft.extraMinutes = (run.extraMinutes ?? 0) + event.added;
      else edit(event.slot).extraRetries = (event.slot.extraRetries ?? 0) + event.added;
      return undefined;
    }
    case "stage_checked": {
      draft.checked = [...(run.checked ?? []), event.stage];
      delete draft.barrier;
      return undefined;
    }
    case "stage_repair": {
      const used = run.barrier?.stage === event.stage ? run.barrier.repairs : 0;
      draft.barrier = { stage: event.stage, repairs: used + 1 };
      const last = run.accepted.findLastIndex((entry) => entry.name === event.task.name);
      if (last >= 0) draft.accepted = run.accepted.filter((_, at) => at !== last);
      reset(event.slot, { feedback: event.feedback });
      return undefined;
    }
    case "stage_asked": {
      const used = run.barrier?.stage === event.stage ? run.barrier.repairs : 0;
      draft.barrier = { stage: event.stage, repairs: used, question: event.question };
      settle(run, ctx);
      return undefined;
    }
    case "completed": {
      setStatus(run, "completed", ctx);
      return undefined;
    }
    case "failed": {
      draft.failure = event.reason;
      setStatus(run, "failed", ctx);
      return undefined;
    }
    case "settled":
      return settle(run, ctx);
    case "amendment_pending": {
      if (!run.agentTime || (run.status !== "paused" && run.status !== "completed"))
        refuse(event, "the build has not stopped");
      draft.amendment = { id: event.id, state: "pending" };
      return undefined;
    }
    case "amendment_decided": {
      if (
        run.amendment?.id !== event.id ||
        run.amendment.state !== "pending" ||
        (run.status !== "paused" && run.status !== "completed")
      )
        refuse(event, "the proposal is no longer pending");
      draft.amendment = { id: event.id, state: event.tasks ? "approved" : "declined" };
      if (event.tasks) {
        // The outcome changed even when the Git tree did not. Retain the worker's
        // conversation, never an earlier candidate, verifier, or acceptance.
        const previous =
          run.slots.find((s) => s.state === "active" && s.worker) ??
          run.slots.findLast((s) => s.worker);
        const slots = event.tasks.map(() => newSlot());
        if (previous?.worker && slots[0]) edit(slots[0]).worker = previous.worker;
        slots[0]?.guidance.push(
          "The person approved amended intent and requirements. The current task supersedes the previous outcome.",
        );
        draft.initialPlan ??= structuredClone(run.plan);
        draft.plan = { ...run.plan, tasks: event.tasks };
        if (run.budgetKey) {
          const [taskId, specId] = JSON.parse(run.budgetKey);
          draft.budgetKey = JSON.stringify([taskId, specId, event.revision]);
        }
        draft.slots = slots;
        draft.planRevision = (run.planRevision ?? 0) + 1;
        draft.accepted = [];
        draft.attempts = [];
        delete draft.checked;
        delete draft.barrier;
        delete draft.lastAnswer;
        delete draft.deliveryAnswer;
        delete draft.endedAt;
        delete draft.pause;
        setStatus(run, "running", ctx);
      } else if (run.status === "paused") {
        for (const slot of run.slots) {
          if (slot.questionKind !== "scope" || !slot.question) continue;
          slot.guidance.push(
            `Decision: ${slot.question.text}\nWork Owner answer: The person declined the amendment. The original approved requirements still apply.`,
          );
          delete edit(slot).question;
          delete edit(slot).questionKind;
        }
        delete draft.pause;
        setStatus(run, "running", ctx);
        settle(run, ctx);
      }
      return undefined;
    }
    case "pause_requested": {
      if (isTerminal(run.status) || run.status === "paused")
        refuse(event, `the workflow is ${run.status}`);
      if (event.at === "now") {
        setStatus(run, "pausing", ctx);
        draft.pauseAt = "now";
        for (const slot of run.slots) withdrawPermission(slot);
      } else draft.pauseAt ??= "turnEnd";
      return undefined;
    }
    case "paused": {
      if (isTerminal(run.status)) refuse(event, `the workflow is ${run.status}`);
      for (const slot of run.slots) withdrawPermission(slot);
      // A private snapshot of each workspace, so resume can say what changed meanwhile.
      let baseline: string | undefined;
      for (const slot of pausedSlots(run)) {
        const taken = event.baselines.get(slot);
        if (taken === undefined) delete edit(slot).pauseBaseline;
        else edit(slot).pauseBaseline = taken;
        baseline ??= taken;
      }
      draft.pause = {
        at: ctx.now,
        turnCutShort: event.turnCutShort,
        ...(baseline === undefined ? {} : { baseline }),
      };
      delete draft.pauseAt;
      setStatus(run, "paused", ctx);
      return undefined;
    }
    case "resumed": {
      if (run.status !== "paused") refuse(event, `the workflow is ${run.status}`);
      const pause = run.pause;
      for (const slot of pausedSlots(run)) {
        const changed = event.changed.get(slot);
        const next = edit(slot);
        next.resumed = {
          pausedAt: pause?.at ?? "an unknown time",
          turnCutShort: pause?.turnCutShort === true,
          ...(changed === undefined
            ? {}
            : { changed: changed.slice(0, 50), changedCount: changed.length }),
        };
        delete next.pauseBaseline;
      }
      delete draft.pause;
      setStatus(run, "running", ctx);
      settle(run, ctx);
      return undefined;
    }
    case "cancelled": {
      if (isTerminal(run.status)) refuse(event, `the workflow is ${run.status}`);
      setStatus(run, "cancelled", ctx);
      for (const slot of run.slots) {
        const next = edit(slot);
        delete next.question;
        delete next.questionKind;
        delete next.retryQuestion;
      }
      delete draft.hold;
      if (run.barrier?.question)
        draft.barrier = { stage: run.barrier.stage, repairs: run.barrier.repairs };
      return undefined;
    }
    case "held": {
      if (run.agentTime && run.status === "completed" && event.kind === "time") {
        delete draft.endedAt;
        draft.pause = { at: ctx.now, turnCutShort: true };
        setStatus(run, "paused", ctx);
      } else if (isTerminal(run.status)) refuse(event, `the workflow is ${run.status}`);
      draft.hold = { kind: event.kind, question: event.question };
      return undefined;
    }
    case "released": {
      const hold = run.hold;
      if (!hold) return undefined;
      const choices = hold.question.choices ?? [];
      if (event.choice !== undefined && !choices.some((choice) => choice.id === event.choice))
        refuse(event, "the question offers no such choice");
      // At its time limit the workflow is allowed as much time again as the plan set.
      if (hold.kind === "time" && run.agentTime && event.choice !== "extend")
        refuse(event, "explicit extension required");
      if (hold.kind === "time")
        draft.extraMinutes = (run.extraMinutes ?? 0) + run.plan.workflowTimeoutMinutes;
      delete draft.hold;
      if (
        hold.kind === "delivery" ||
        (hold.kind === "time" && run.agentTime && run.slots.every((s) => s.state === "accepted"))
      ) {
        // Nothing of the run itself waits: its tasks are done, and the step is the caller's to take.
        delete draft.pause;
        setStatus(run, "completed", ctx);
      }
      const choice = choices.length > 0 ? (event.choice ?? choices[0]?.id) : undefined;
      const label = choices.find((offered) => offered.id === choice)?.label;
      const answer = {
        id: hold.question.id,
        answer: event.answer,
        ...(choice === undefined ? {} : { choice }),
        ...(label === undefined ? {} : { label }),
        ...(event.note === undefined ? {} : { note: event.note }),
      };
      draft.lastAnswer = answer;
      if (hold.kind === "delivery") draft.deliveryAnswer = answer;
      return undefined;
    }
    case "delivery_held": {
      if (run.status !== "completed") refuse(event, `the workflow is ${run.status}`);
      draft.hold = { kind: "delivery", question: event.question };
      // The new question's answer is the one the caller reads next.
      delete draft.deliveryAnswer;
      delete draft.endedAt;
      draft.pause = { at: ctx.now, turnCutShort: false };
      setStatus(run, "paused", ctx);
      return undefined;
    }
    case "delivery_review": {
      const hold = run.hold;
      if (hold?.kind !== "delivery") refuse(event, "no stopped step waits");
      draft.hold = {
        kind: "delivery",
        question: { ...hold.question, ownerReview: event.ownerReview },
      };
      return undefined;
    }
    case "extended": {
      if (run.status !== "completed") refuse(event, `the workflow is ${run.status}`);
      // A repeated start with the run's key still finds the plan it was started with.
      draft.initialPlan ??= structuredClone(run.plan);
      // Retain prior submissions in the event log when the bounded snapshot fills.
      const offset = event.rotate ? 1 : 0;
      draft.plan = { ...run.plan, tasks: [...run.plan.tasks.slice(offset), ...event.tasks] };
      if (offset) draft.accepted = run.accepted.slice(offset);
      const repair = event.tasks.map(() => newSlot());
      const previous = run.slots.at(-1);
      const next = repair[0];
      if (
        run.agentTime &&
        next &&
        repair.length === 1 &&
        previous?.worker &&
        !event.tasks[0]?.lane &&
        !run.plan.tasks.at(-1)?.lane
      )
        edit(next).worker = previous.worker;
      draft.slots = [...run.slots.slice(offset), ...repair];
      draft.planRevision = (run.planRevision ?? 0) + 1;
      delete draft.endedAt;
      setStatus(run, "running", ctx);
      return undefined;
    }
    case "barrier_answered": {
      const barrier = run.barrier;
      if (isTerminal(run.status) || !barrier?.question)
        refuse(event, "no stage waits for an answer");
      // The person lets the stage pass; the coordinator's check is not asked for again.
      draft.checked = [...(run.checked ?? []), barrier.stage];
      delete draft.barrier;
      draft.lastAnswer = { id: barrier.question.id, answer: event.answer };
      settle(run, ctx);
      return undefined;
    }
    case "question_answered": {
      const question = event.slot.question;
      if (isTerminal(run.status) || !question) refuse(event, "the task asks nothing");
      const slot = edit(event.slot);
      const reviewExtension = slot.questionKind === "rounds";
      if (slot.retryQuestion === question.id) {
        // The person allows more retries: the task goes on in a fresh session.
        slot.extraRetries = (slot.extraRetries ?? 0) + retryStep(run.plan);
        slot.generation++;
      }
      delete slot.question;
      delete slot.questionKind;
      delete slot.retryQuestion;
      draft.lastAnswer = { id: question.id, answer: event.answer };
      settle(run, ctx);
      if (!event.held && !reviewExtension)
        slot.guidance.push(
          `Decision: ${question.text}\n${event.workOwner ? "Work Owner" : "User"} answer: ${event.answer}`,
        );
      return undefined;
    }
    case "reloaded": {
      if (isTerminal(run.status)) return { outcome: "kept", slots: [] } satisfies Reloaded;
      if (run.status === "pausing" || run.pauseAt !== undefined) {
        // The owner died mid-pause: the workflow ends up paused, never interrupted.
        for (const slot of run.slots) withdrawPermission(slot);
        if (!run.agentTime) for (const slot of activeSlots(run)) retire(slot);
        draft.pause = event.pause;
        delete draft.pauseAt;
        setStatus(run, "paused", ctx);
        return { outcome: "paused", slots: [] } satisfies Reloaded;
      }
      if (run.status === "paused") {
        for (const slot of run.slots) withdrawPermission(slot);
        return { outcome: "kept", slots: [] } satisfies Reloaded;
      }
      const asked = run.slots.filter(
        (slot) => slot.questionKind === "permission" || Boolean(slot.question?.options),
      );
      if (run.status === "needs_input" && asked.length > 0) {
        // A permission request does not outlive the session that made it.
        for (const slot of run.slots) withdrawPermission(slot);
        if (!run.agentTime) for (const slot of activeSlots(run)) retire(slot);
        setStatus(run, "running", ctx);
        for (const slot of asked)
          edit(slot).feedback +=
            `\nCode60 restarted while awaiting a session permission decision. ${event.notice}`;
        return { outcome: "resumed", slots: asked } satisfies Reloaded;
      }
      const open = run.slots.filter((slot) => slot.worker || slot.verifier);
      if (open.length > 0 && !run.agentTime) for (const slot of activeSlots(run)) retire(slot);
      if (!run.agentTime)
        for (const slot of open) edit(slot).feedback += `\nCode60 restarted. ${event.notice}`;
      return { outcome: "resumed", slots: open } satisfies Reloaded;
    }
  }
}
