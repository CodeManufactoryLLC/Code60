import { describe, expect, it } from "vitest";
import {
  type TransitionContext,
  transition,
  WorkflowHalted,
  type WorkflowTransition,
} from "./workflow-machine.js";
import {
  type Accepted,
  newSlot,
  type PlanTask,
  parseStored,
  planSchema,
  type Question,
  readySlots,
  type Status,
  type StoredRun,
  type TaskSlot,
  taskState,
} from "./workflow-state.js";

const NOW = "2026-12-15T10:00:00.000Z";

const task = (name: string, placement: Partial<PlanTask> = {}): PlanTask => ({
  name,
  instructions: `Do ${name}`,
  verify: `Check ${name}`,
  ...placement,
});

/** A workflow as the engine holds it, built from plain data: no agent, no Git, no disk. */
function workflow(
  tasks: PlanTask[] = [task("one")],
  plan: Record<string, unknown> = {},
  state: Partial<StoredRun> = {},
): StoredRun {
  return {
    id: "run",
    plan: planSchema.parse({
      repository: "/repo",
      provider: "agent",
      tasks,
      confirmed: true,
      idempotencyKey: "key",
      ...plan,
    }),
    baseline: "base",
    slots: tasks.map(newSlot),
    status: "running",
    accepted: [],
    attempts: [],
    cursor: 0,
    checkout: "/repo",
    startedAt: NOW,
    turns: 0,
    children: [],
    ...state,
  };
}

const staged = (state: Partial<StoredRun> = {}) =>
  workflow(
    [
      task("first", { id: "T1", stage: 1, lane: "A" }),
      task("second", { id: "T2", stage: 2, lane: "A" }),
    ],
    { workspace: "worktree", coordinator: true },
    state,
  );

const slotOf = (run: StoredRun, at = 0): TaskSlot => {
  const slot = run.slots[at];
  if (!slot) throw new Error(`no task ${at}`);
  return slot;
};

/** Sets up a task's saved state for a test; transitions under test go through `transition`. */
const given = (slot: TaskSlot, state: Partial<TaskSlot>): void => {
  Object.assign(slot, state);
};

const idle: TransitionContext = { now: NOW, busy: () => false };
const busy = (...slots: TaskSlot[]): TransitionContext => ({
  now: NOW,
  busy: (slot) => slots.includes(slot),
});

const send = <E extends WorkflowTransition>(
  run: StoredRun,
  event: E,
  ctx: TransitionContext = idle,
) => transition(run, event, ctx);

const question = (id = "q1"): Question => ({ id, text: "Which one?" });

const accepted = (name: string): Accepted => ({
  name,
  result: "done",
  revision: "rev",
  worker: "w",
  verifier: "v",
  verdict: { decision: "accept", reason: "fine" },
});

describe("workflow state machine", () => {
  describe("the workflow's own work", () => {
    const work = (run: StoredRun): WorkflowTransition[] => [
      { type: "task_started", slot: slotOf(run) },
      { type: "reply_read", slot: slotOf(run) },
      { type: "reply_unreadable", slot: slotOf(run), feedback: "again" },
      { type: "submitted", slot: slotOf(run), candidate: { summary: "s", revision: "r" } },
      { type: "repair", slot: slotOf(run), reason: "no" },
      { type: "task_accepted", slot: slotOf(run), accepted: accepted("one") },
      { type: "attempt_ended", slot: slotOf(run), reason: "crashed", questionId: "q" },
      { type: "asked", slot: slotOf(run), question: question(), kind: "scope" },
      { type: "completed" },
      { type: "failed", reason: "no" },
    ];

    it.each<Status>(["paused", "cancelled", "completed", "failed"])(
      "is refused once the workflow is %s, and changes nothing",
      (status) => {
        const run = workflow([task("one")], {}, { status });
        const before = structuredClone(run);
        for (const event of work(run)) expect(() => send(run, event)).toThrow(WorkflowHalted);
        expect(run).toEqual(before);
      },
    );

    it("finishes the step it is in while the workflow is pausing", () => {
      const run = workflow([task("one")], {}, { status: "pausing", pauseAt: "now" });
      given(slotOf(run), { state: "active", phase: "verifier" });
      send(run, { type: "task_accepted", slot: slotOf(run), accepted: accepted("one") });
      expect(slotOf(run).state).toBe("accepted");
      // Its last task is accepted, so the workflow is over and its pause is moot.
      expect(run.status).toBe("completed");
      expect(run.pauseAt).toBeUndefined();
      expect(run.endedAt).toBe(NOW);
    });

    it("starts a task once, and refuses to start one that is already under way", () => {
      const run = workflow();
      send(run, { type: "task_started", slot: slotOf(run), briefing: "mind the tests" });
      expect(slotOf(run)).toMatchObject({ state: "active", briefing: "mind the tests" });
      expect(() => send(run, { type: "task_started", slot: slotOf(run) })).toThrow(TypeError);
    });

    it("hands work to a fresh verifier, and sends rejected work back to the same worker", () => {
      const run = workflow();
      const slot = slotOf(run);
      send(run, { type: "task_started", slot });
      send(run, {
        type: "session_started",
        slot,
        role: "worker",
        session: "w1",
        child: "cw",
        notes: [],
        toldOfResume: false,
      });
      send(run, { type: "submitted", slot, candidate: { summary: "did it", revision: "r1" } });
      expect(slot).toMatchObject({ phase: "verifier", feedback: "", worker: "w1" });
      send(run, {
        type: "session_started",
        slot,
        role: "verifier",
        session: "v1",
        child: "cv",
        notes: [],
        toldOfResume: false,
      });

      expect(send(run, { type: "repair", slot, reason: "tests fail" })).toBe("repair");
      expect(slot).toMatchObject({
        phase: "worker",
        feedback: "tests fail",
        repairsUsed: 1,
        worker: "w1",
        childRuns: { worker: "cw" },
      });
      expect(slot.verifier).toBeUndefined();
      expect(run.attempts).toEqual(["tests fail"]);
    });

    it("says when no repair is left, and changes nothing then", () => {
      const run = workflow([task("one")], { repairs: 1 });
      const slot = slotOf(run);
      given(slot, { state: "active", repairsUsed: 1, feedback: "earlier" });
      expect(send(run, { type: "repair", slot, reason: "again" })).toBe("spent");
      expect(slot).toMatchObject({ repairsUsed: 1, feedback: "earlier" });
      expect(run.attempts).toEqual([]);
    });

    it("counts unreadable replies apart from repairs", () => {
      const run = workflow([task("one")], { repairs: 2 });
      const slot = slotOf(run);
      given(slot, { state: "active" });
      expect(send(run, { type: "reply_unreadable", slot, feedback: "use JSON" })).toBe("again");
      expect(send(run, { type: "reply_unreadable", slot, feedback: "use JSON" })).toBe("again");
      // The replies in the wrong form used up none of the task's repairs.
      expect(slot).toMatchObject({ formatErrors: 2, repairsUsed: 0, feedback: "use JSON" });
      expect(run.attempts).toEqual([]);
      expect(send(run, { type: "reply_unreadable", slot, feedback: "use JSON" })).toBe("spent");
      expect(slot.formatErrors).toBe(2);

      send(run, { type: "reply_read", slot });
      expect(slot.formatErrors).toBe(0);
      // Every repair is still there for work a verifier rejects.
      expect(send(run, { type: "repair", slot, reason: "wrong" })).toBe("repair");
      expect(send(run, { type: "repair", slot, reason: "wrong" })).toBe("repair");
      expect(send(run, { type: "repair", slot, reason: "wrong" })).toBe("spent");
    });

    it("retries a failed attempt in a fresh session while a retry is left", () => {
      const run = workflow([task("one")], { retries: 1 });
      const slot = slotOf(run);
      given(slot, {
        state: "active",
        phase: "verifier",
        worker: "w1",
        verifier: "v1",
        childRuns: { worker: "cw", verifier: "cv" },
        candidate: { summary: "s", revision: "r" },
        repairsUsed: 2,
        formatErrors: 1,
      });
      const next = send(run, {
        type: "attempt_ended",
        slot,
        reason: "It crashed.",
        questionId: "q",
      });
      expect(next).toBe("retry");
      expect(slot).toMatchObject({
        state: "active",
        phase: "worker",
        generation: 1,
        repairsUsed: 0,
        formatErrors: 0,
        feedback: "It crashed. Inspect existing work before continuing.",
      });
      expect(slot.worker ?? slot.verifier ?? slot.childRuns ?? slot.candidate).toBeUndefined();
      expect(run.attempts).toEqual(["It crashed."]);
      expect(run.status).toBe("running");
    });

    it("continues a turn that stopped at a limit until the attempt's continues are used", () => {
      const run = workflow([task("one")], { autoContinues: 2 });
      const slot = slotOf(run);
      given(slot, { state: "active" });
      expect(send(run, { type: "turn_limited", slot })).toBe("continue");
      expect(send(run, { type: "turn_limited", slot })).toBe("continue");
      expect(slot.autoContinues).toBe(2);
      expect(send(run, { type: "turn_limited", slot })).toBe("spent");
      expect(slot.autoContinues).toBe(2);

      // A fresh attempt, and each decision of the coordinator, starts the count again.
      send(run, { type: "attempt_ended", slot, reason: "It stopped.", questionId: "q" });
      expect(slot.autoContinues).toBe(0);
      send(run, { type: "turn_limited", slot });
      send(run, { type: "decision_started", slot });
      expect(slot.autoContinues).toBe(0);
    });

    it("continues no limited turn when the plan turns automatic continues off", () => {
      const run = workflow([task("one")], { autoContinues: 0 });
      const slot = slotOf(run);
      given(slot, { state: "active" });
      expect(send(run, { type: "turn_limited", slot })).toBe("spent");
    });

    it("asks the person for more retries instead of failing, and waits", () => {
      const run = workflow([task("one")], { retries: 1 });
      const slot = slotOf(run);
      given(slot, { state: "active", generation: 1 });
      const next = send(run, {
        type: "attempt_ended",
        slot,
        reason: "It crashed.",
        proposal: "Split the task.",
        questionId: "more",
      });
      expect(next).toBe("asked");
      expect(slot.generation).toBe(1);
      expect(slot.retryQuestion).toBe("more");
      expect(slot.question?.text).toBe(
        [
          "one did not finish after 2 tries.",
          "Why: It crashed.",
          "Coordinator: Split the task.",
          "Answer to give it 1 more try, or stop the workflow.",
        ].join("\n"),
      );
      expect(run.status).toBe("needs_input");
      expect(taskState(run, run.status, 0)).toBe("needs_input");

      send(run, { type: "question_answered", slot, answer: "yes", held: false });
      expect(slot).toMatchObject({ generation: 2, extraRetries: 1 });
      expect(slot.question ?? slot.retryQuestion).toBeUndefined();
      expect(run.lastAnswer).toEqual({ id: "more", answer: "yes" });
      expect(run.status).toBe("running");
      expect(slot.guidance.at(-1)).toContain("User answer: yes");
    });

    it("does not set a pausing workflow back to running when an attempt ends", () => {
      const run = workflow([task("one")], {}, { status: "pausing", pauseAt: "now" });
      given(slotOf(run), { state: "active" });
      send(run, { type: "attempt_ended", slot: slotOf(run), reason: "cut off", questionId: "q" });
      expect(run.status).toBe("pausing");
    });

    it("lets an agent decide for itself a bounded number of times when nobody attends", () => {
      const run = workflow([task("one")], { unattended: true });
      const slot = slotOf(run);
      const decide = () => send(run, { type: "decided_unattended", slot, limit: 2 });
      expect([decide(), decide(), decide()]).toEqual(["decide", "decide", "spent"]);
      expect(slot.unattendedQuestions).toBe(3);
    });

    it("needs input only when a task waits and nothing else can go on", () => {
      const tasks = [
        task("a", { id: "A", stage: 1, lane: "A" }),
        task("b", { id: "B", stage: 1, lane: "B" }),
      ];
      const run = workflow(tasks, { workspace: "worktree" });
      const [a, b] = [slotOf(run, 0), slotOf(run, 1)];
      given(a, { state: "active" });
      given(b, { state: "active" });
      // The other task of the stage is being worked on.
      send(run, { type: "asked", slot: a, question: question("qa"), kind: "scope" }, busy(b));
      expect(run.status).toBe("running");
      expect(readySlots(run)).toEqual([b]);
      // Now both wait.
      send(run, { type: "asked", slot: b, question: question("qb"), kind: "permission" });
      expect(run.status).toBe("needs_input");
      // The agent withdrew its permission request: that task can go on.
      send(run, { type: "permission_withdrawn", slot: b });
      expect(b.question).toBeUndefined();
      expect(run.status).toBe("running");
      expect(send(run, { type: "settled" })).toBe(false);
    });

    it("accepts a task, and completes only when no stage waits for its check", () => {
      const run = staged();
      send(run, { type: "task_started", slot: slotOf(run) });
      send(run, { type: "task_accepted", slot: slotOf(run), accepted: accepted("first") });
      expect(run.accepted.map((entry) => entry.name)).toEqual(["first"]);
      // The next stage does not start before the coordinator checked this one.
      expect(readySlots(run)).toEqual([]);
      send(run, { type: "stage_checked", stage: 1 });
      expect(run.checked).toEqual([1]);
      expect(readySlots(run)).toEqual([slotOf(run, 1)]);

      send(run, { type: "task_accepted", slot: slotOf(run, 1), accepted: accepted("second") });
      // Every task is accepted, but stage 2 is not checked yet.
      expect(run.status).toBe("running");
      send(run, { type: "stage_checked", stage: 2 });
      send(run, { type: "completed" });
      expect(run.status).toBe("completed");
      expect(run.endedAt).toBe(NOW);
    });

    it("sends an accepted task back when its stage fails the check, then asks the person", () => {
      const run = staged();
      const slot = slotOf(run);
      const first = run.plan.tasks[0] as PlanTask;
      send(run, { type: "task_accepted", slot, accepted: accepted("first") });
      send(run, { type: "stage_repair", stage: 1, slot, task: first, feedback: "It broke." });
      expect(run.barrier).toEqual({ stage: 1, repairs: 1 });
      expect(run.accepted).toEqual([]);
      expect(slot).toMatchObject({ state: "pending", feedback: "It broke." });

      send(run, { type: "task_accepted", slot, accepted: accepted("first") });
      send(run, { type: "stage_asked", stage: 1, question: question("stage") });
      expect(run.barrier).toEqual({ stage: 1, repairs: 1, question: question("stage") });
      expect(run.status).toBe("needs_input");

      send(run, { type: "barrier_answered", answer: "go on" });
      expect(run.barrier).toBeUndefined();
      expect(run.checked).toEqual([1]);
      expect(run.lastAnswer).toEqual({ id: "stage", answer: "go on" });
      expect(run.status).toBe("running");
    });

    it("raises a limit by the run's own decision", () => {
      const run = workflow([task("one")], { workflowTimeoutMinutes: 10 });
      send(run, { type: "limit_raised", limit: "time", added: 10 });
      send(run, { type: "limit_raised", limit: "retries", slot: slotOf(run), added: 2 });
      expect(run.extraMinutes).toBe(10);
      expect(slotOf(run).extraRetries).toBe(2);
    });

    it("fails the workflow with its reason", () => {
      const run = workflow();
      send(run, { type: "failed", reason: "A task failed." });
      expect(run).toMatchObject({ status: "failed", failure: "A task failed.", endedAt: NOW });
    });
  });

  describe("pause, resume and cancel", () => {
    it("pauses now: asks for nothing more, then keeps each task's snapshot", () => {
      const run = workflow();
      const slot = slotOf(run);
      given(slot, {
        state: "active",
        question: { id: "p", text: "Run it?", options: [{ id: "allow", name: "Allow" }] },
        questionKind: "permission",
      });
      send(run, { type: "pause_requested", at: "now" });
      expect(run).toMatchObject({ status: "pausing", pauseAt: "now" });
      // A permission request does not outlive the turn that made it.
      expect(slot.question).toBeUndefined();

      send(run, { type: "paused", turnCutShort: true, baselines: new Map([[slot, "tree-1"]]) });
      expect(run).toMatchObject({
        status: "paused",
        pause: { at: NOW, turnCutShort: true, baseline: "tree-1" },
      });
      expect(run.pauseAt).toBeUndefined();
      expect(slot.pauseBaseline).toBe("tree-1");

      send(run, { type: "resumed", changed: new Map([[slot, ["a.ts", "b.ts"]]]) });
      expect(run.status).toBe("running");
      expect(run.pause).toBeUndefined();
      expect(slot.pauseBaseline).toBeUndefined();
      expect(slot.resumed).toEqual({
        pausedAt: NOW,
        turnCutShort: true,
        changed: ["a.ts", "b.ts"],
        changedCount: 2,
      });
    });

    it("pauses at the end of the turn without stopping the work under way", () => {
      const run = workflow();
      send(run, { type: "pause_requested", at: "turnEnd" });
      expect(run).toMatchObject({ status: "running", pauseAt: "turnEnd" });
      // The turn that is running may still hand in its work.
      send(run, { type: "task_started", slot: slotOf(run) });
      send(run, {
        type: "submitted",
        slot: slotOf(run),
        candidate: { summary: "s", revision: "r" },
      });
      expect(slotOf(run).phase).toBe("verifier");
    });

    it("tells a resumed session of the pause once", () => {
      const run = workflow();
      const slot = slotOf(run);
      given(slot, { state: "active", resumed: { pausedAt: NOW, turnCutShort: false } });
      send(run, {
        type: "session_started",
        slot,
        role: "worker",
        session: "w2",
        child: "c2",
        notes: ["The run was paused."],
        toldOfResume: true,
      });
      expect(slot.feedback).toBe("\nThe run was paused.");
      expect(slot.resumed).toBeUndefined();
    });

    it("cancels: drops every question and cannot be paused, resumed or cancelled again", () => {
      const run = staged({ hold: { kind: "time", question: question("hold") } });
      given(slotOf(run), { question: question(), retryQuestion: "q1" });
      send(run, { type: "task_accepted", slot: slotOf(run), accepted: accepted("first") });
      send(run, { type: "stage_asked", stage: 1, question: question("stage") });
      send(run, { type: "cancelled" });
      expect(run).toMatchObject({ status: "cancelled", endedAt: NOW });
      expect(run.hold).toBeUndefined();
      expect(run.barrier).toEqual({ stage: 1, repairs: 0 });
      expect(run.slots.some((slot) => slot.question ?? slot.retryQuestion)).toBe(false);

      for (const event of [
        { type: "cancelled" },
        { type: "pause_requested", at: "now" },
        { type: "paused", turnCutShort: false, baselines: new Map() },
        { type: "resumed", changed: new Map() },
        { type: "held", kind: "time", question: question() },
      ] satisfies WorkflowTransition[])
        expect(() => send(run, event)).toThrow(TypeError);
      expect(run.status).toBe("cancelled");
    });

    it("refuses an answer nobody is waiting for", () => {
      const run = workflow();
      expect(() => send(run, { type: "barrier_answered", answer: "ok" })).toThrow(TypeError);
      expect(() =>
        send(run, { type: "question_answered", slot: slotOf(run), answer: "ok", held: false }),
      ).toThrow(TypeError);
    });
  });

  describe("questions of the engine itself", () => {
    it("allows as much time again when the person lets a workflow at its time limit go on", () => {
      const run = workflow([task("one")], { workflowTimeoutMinutes: 30 }, { status: "paused" });
      send(run, { type: "held", kind: "time", question: question("time") });
      send(run, { type: "released", answer: "Resumed." });
      expect(run.extraMinutes).toBe(30);
      expect(run.hold).toBeUndefined();
      expect(run.lastAnswer).toEqual({ id: "time", answer: "Resumed." });
      // Releasing is not resuming: the workflow stays paused until it is resumed.
      expect(run.status).toBe("paused");
      expect(send(run, { type: "released", answer: "again" })).toBeUndefined();
      expect(run.extraMinutes).toBe(30);
    });

    it("holds a completed workflow for a stopped delivery step, and completes it again", () => {
      const run = workflow([task("one")], {}, { status: "completed", endedAt: "earlier" });
      send(run, { type: "delivery_held", question: question("push") });
      expect(run).toMatchObject({
        status: "paused",
        hold: { kind: "delivery" },
        pause: { at: NOW, turnCutShort: false },
      });
      expect(run.endedAt).toBeUndefined();
      send(run, { type: "released", answer: "try again" });
      expect(run).toMatchObject({ status: "completed", endedAt: NOW });
      expect(run.pause ?? run.hold).toBeUndefined();
    });

    describe("a stop question with choices", () => {
      const offered = (): Question => ({
        id: "stop",
        text: "Your decision: the review found problems.",
        choices: [
          { id: "repair", label: "Repair and review again" },
          { id: "merge", label: "Merge as it is", detail: "Skips the repair." },
        ],
        findings: "- A test is missing.",
      });
      const held = () => {
        const run = workflow([task("one")], {}, { status: "completed", endedAt: "earlier" });
        send(run, { type: "delivery_held", question: offered() });
        return run;
      };

      it("records the choice and the note the person gave", () => {
        const run = held();
        send(run, { type: "released", answer: "Keep it small.", choice: "merge", note: "Small." });
        // The chosen choice's label is kept with it, for the Handed back status (REQ-3.1).
        const answer = {
          id: "stop",
          answer: "Keep it small.",
          choice: "merge",
          label: "Merge as it is",
          note: "Small.",
        };
        expect(run.lastAnswer).toEqual(answer);
        expect(run.deliveryAnswer).toEqual(answer);
        expect(run.status).toBe("completed");
      });

      it("takes the first choice when the answer names none (REQ-1.6)", () => {
        const run = held();
        send(run, { type: "released", answer: "Resumed." });
        expect(run.lastAnswer).toEqual({
          id: "stop",
          answer: "Resumed.",
          choice: "repair",
          label: "Repair and review again",
        });
        expect(run.deliveryAnswer).toEqual(run.lastAnswer);
      });

      it("refuses a choice the question does not offer, and changes nothing", () => {
        const run = held();
        const before = structuredClone(run);
        expect(() => send(run, { type: "released", answer: "x", choice: "push" })).toThrow(
          TypeError,
        );
        expect(run).toEqual(before);
      });

      it("forgets the last delivery answer when a step asks again", () => {
        const run = held();
        send(run, { type: "released", answer: "go", choice: "repair" });
        send(run, { type: "delivery_held", question: question("again") });
        expect(run.deliveryAnswer).toBeUndefined();
        // A question without choices records only its text, as before.
        send(run, { type: "released", answer: "try again" });
        expect(run.deliveryAnswer).toEqual({ id: "again", answer: "try again" });
      });

      it("keeps the delivery answer apart from other questions' answers", () => {
        const run = workflow([task("one")], {}, { status: "paused" });
        send(run, { type: "held", kind: "time", question: question("time") });
        send(run, { type: "released", answer: "Resumed." });
        expect(run.lastAnswer).toEqual({ id: "time", answer: "Resumed." });
        expect(run.deliveryAnswer).toBeUndefined();
      });
    });

    it("reads workflows saved before stop questions had choices (REQ-4.1)", () => {
      const run = workflow([task("one")], {}, { status: "paused" });
      const saved = {
        plan: run.plan,
        baseline: run.baseline,
        status: "paused",
        accepted: [],
        attempts: [],
        slots: run.slots,
        lastAnswer: { id: "old", answer: "fine" },
        hold: { kind: "delivery", question: { id: "q", text: "After the build, it stopped." } },
      };
      const parsed = parseStored(JSON.parse(JSON.stringify(saved)));
      expect(parsed?.lastAnswer).toEqual({ id: "old", answer: "fine" });
      expect(parsed?.hold?.question).toEqual({ id: "q", text: "After the build, it stopped." });
      expect(parsed?.deliveryAnswer).toBeUndefined();
      // The saved question without choices is still answered with text alone; the engine passes
      // the text as the note, with no choice. Loaded as the engine loads it, over a run of its own.
      const loaded = Object.assign(run, parsed);
      send(loaded, { type: "released", answer: "Take it again.", note: "Take it again." });
      expect(loaded.status).toBe("completed");
      expect(loaded.hold).toBeUndefined();
      const recorded = { id: "q", answer: "Take it again.", note: "Take it again." };
      expect(loaded.lastAnswer).toEqual(recorded);
      expect(loaded.deliveryAnswer).toEqual(recorded);
      const offered = parseStored({
        ...saved,
        hold: {
          kind: "delivery",
          question: {
            id: "q",
            text: "Your decision: it stopped.",
            choices: [{ id: "a", label: "Do A", detail: "More" }],
            findings: "- one",
          },
        },
        deliveryAnswer: { id: "p", answer: "x", choice: "a", note: "n" },
      });
      expect(offered?.hold?.question.choices).toEqual([{ id: "a", label: "Do A", detail: "More" }]);
      expect(offered?.deliveryAnswer).toEqual({ id: "p", answer: "x", choice: "a", note: "n" });
    });

    it("gives a completed workflow more tasks, and only a completed one", () => {
      const run = workflow([task("one")], {}, { status: "completed", endedAt: "earlier" });
      given(slotOf(run), { state: "accepted" });
      const started = run.plan;
      send(run, { type: "extended", tasks: [task("repair")] });
      expect(run.plan.tasks.map((entry) => entry.name)).toEqual(["one", "repair"]);
      expect(run.slots.map((slot) => slot.state)).toEqual(["accepted", "pending"]);
      expect(run).toMatchObject({ status: "running", planRevision: 1, initialPlan: started });
      expect(run.endedAt).toBeUndefined();
      expect(() => send(run, { type: "extended", tasks: [task("more")] })).toThrow(TypeError);
    });
  });

  describe("after a restart", () => {
    const reloaded: WorkflowTransition = {
      type: "reloaded",
      pause: { at: NOW, turnCutShort: true },
      notice: "Look first.",
    };

    it("ends a pause that was under way as paused", () => {
      const run = workflow([task("one")], {}, { status: "pausing", pauseAt: "now" });
      given(slotOf(run), { state: "active", worker: "w1" });
      expect(send(run, reloaded)).toEqual({ outcome: "paused", slots: [] });
      expect(run).toMatchObject({ status: "paused", pause: { at: NOW, turnCutShort: true } });
      expect(run.pauseAt).toBeUndefined();
      expect(slotOf(run).worker).toBeUndefined();
    });

    it("keeps a paused workflow paused, without its permission requests", () => {
      const run = workflow([task("one")], {}, { status: "paused" });
      given(slotOf(run), { question: question("perm"), questionKind: "permission" });
      expect(send(run, reloaded)).toEqual({ outcome: "kept", slots: [] });
      expect(slotOf(run).question).toBeUndefined();
      expect(run.status).toBe("paused");
    });

    it("goes on in a fresh session after a permission request the restart lost", () => {
      const run = workflow([task("one")], {}, { status: "needs_input" });
      const slot = slotOf(run);
      given(slot, {
        state: "active",
        phase: "verifier",
        worker: "w1",
        question: question("perm"),
        questionKind: "permission",
      });
      expect(send(run, reloaded)).toEqual({ outcome: "resumed", slots: [slot] });
      expect(run.status).toBe("running");
      expect(slot).toMatchObject({ phase: "worker" });
      expect(slot.question ?? slot.worker).toBeUndefined();
      expect(slot.feedback).toContain("awaiting a session permission decision. Look first.");
    });

    it("keeps a question of scope waiting, and restarts the tasks that had sessions", () => {
      const run = workflow([task("one")], {}, { status: "needs_input" });
      const slot = slotOf(run);
      given(slot, { state: "active", worker: "w1", question: question("scope") });
      expect(send(run, reloaded)).toEqual({ outcome: "resumed", slots: [slot] });
      expect(run.status).toBe("needs_input");
      expect(slot.question).toEqual(question("scope"));
      expect(slot.feedback).toBe("\nCode60 restarted. Look first.");
    });

    it("leaves a workflow that is over as it is", () => {
      const run = workflow([task("one")], {}, { status: "completed" });
      const before = structuredClone(run);
      expect(send(run, reloaded)).toEqual({ outcome: "kept", slots: [] });
      expect(run).toEqual(before);
    });
  });
});
