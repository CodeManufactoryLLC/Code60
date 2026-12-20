/**
 * The whole Factory line, from Queued to Done, with scripted agents in place of a provider: each
 * scenario makes one thing go wrong and says where the spec must end up. The rule they all hold
 * the line to: a spec is Done, or it stops with words a person can read. It never just sits.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runFactoryArm } from "../scripts/factory-benchmark.mjs";
import { DesktopWorkflows } from "../src/application/index.js";
import {
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
} from "../src/application/plugins/index.js";
import { specFileMarkdown, specPlanWorkflow } from "../src/contracts/index.js";
import { defaultDeps } from "../src/core/index.js";
import { factoryBuilds, factoryReviewer } from "../src/gateway/factory-builds.js";
import { estimateTurnUsage } from "../src/usage/usage-estimator.js";
import { LINE_TASK, removeIn, scriptedAgents, writeIn } from "./support/factory-line.mjs";

/** One whole Factory run with scripted agents: worktrees, Git merges and the check command. */
const LINE_TEST_MS = 90_000;
/** How long a run may take before the scenario calls it stuck. */
const LINE_RUN_MS = 45_000;
/** The same for a run whose test moves the clock forward by minutes. */
const CLOCK_RUN_MS = 20 * 60_000;
/** How long to wait for one scripted turn to begin. */
const TURN_WAIT_MS = 30_000;

const modules = {
  DatabaseSync,
  DesktopWorkflows,
  HostPlugins,
  migratePlugins,
  PLUGIN_MIGRATIONS,
  sqliteStore,
  specFileMarkdown,
  factoryBuilds,
  factoryReviewer,
  estimateTurnUsage,
};

const cleanups = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const approve = async () => ({ decision: "approve", summary: "It meets the spec.", findings: [] });
const askForChanges = async () => ({
  decision: "changes",
  summary: "It does not meet the spec.",
  findings: [{ title: "a.txt is wrong", body: "a.txt does not hold its own name.", file: "a.txt" }],
});
const reject = { kind: "verdict", decision: "reject", reason: "The text of the file is wrong." };
const repairStage = {
  kind: "stage",
  decision: "repair",
  task: "T1",
  reason: "Look at a.txt again.",
};
const crash = () => new Error("agent exited with code 1");

/** Only `task`'s turns, and of those only the ones `when` picks, get `reply`. */
const on =
  (task, reply, when = () => true) =>
  (turn) =>
    turn.task === task && when(turn)
      ? typeof reply === "function"
        ? reply(turn)
        : reply
      : undefined;
/** Only the coordinator's turns at `point` that `when` picks get `reply`. */
const at =
  (point, reply, when = () => true) =>
  (turn) =>
    turn.point === point && when(turn) ? reply : undefined;
const first = (turn) => turn.turn === 1;

/**
 * Runs the line once with `scenario.script` for its agents. `answer`, when given, answers every question the build stops at, as a
 * person would on the spec's Building stage, at most `answers` times. Gives the run's result, the
 * scripted agents, and each question with the note the spec's card showed at the time.
 */
async function line(scenario = {}) {
  const { script = {}, review = approve, answer, answers = 4, settings, during } = scenario;
  const root = await realpath(await mkdtemp(join(tmpdir(), "c60-line-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const agents = scriptedAgents(script);
  const questions = [];
  // Coordinator and lane regressions still exercise the staged engine. Feed
  // that baseline the original staged fixture at the dispatch boundary only.
  // Every other scenario uses the real outcome dispatch path unchanged.
  const baseline = script.coordinator || scenario.staged;
  const runtime = baseline
    ? {
        ...modules,
        factoryBuilds(...args) {
          const builds = factoryBuilds(...args);
          const steps = Object.fromEntries(
            ["intent", "requirements", "design", "plan"].map((step) => [
              step,
              { status: "approved" },
            ]),
          );
          const plan = specPlanWorkflow({ ...LINE_TASK.spec, steps, context: [] });
          return {
            ...builds,
            start(input) {
              const tasks = plan.tasks.map((task) => ({ ...task, checks: input.tasks[0].checks }));
              return builds.start({ ...input, tasks });
            },
          };
        },
      }
    : modules;
  const reviews = [];
  const hosted = {
    ...runtime,
    DesktopWorkflows: class extends DesktopWorkflows {
      constructor(...args) {
        super(...args);
        if (baseline && !scenario.owner) return;
        this.attachSpecCoordinator(async (_target, decision) => {
          if (decision.point === "stage_barrier") return { kind: "stage", decision: "pass" };
          if (decision.point !== "question") return;
          const request = JSON.parse(decision.data);
          reviews.push(request);
          return (
            scenario.owner?.(request) ?? {
              kind: "escalate",
              question: "Which scope?",
              recommendation: "Keep the scope.",
            }
          );
        });
      }
    },
  };
  const running = runFactoryArm(hosted, {
    task: LINE_TASK,
    codebaseTools: scenario.codebaseTools,
    root,
    deps: { ...defaultDeps(), agents },
    provider: "claude",
    command: ["scripted"],
    env: {
      ...process.env,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_STATE_HOME: join(root, "state"),
    },
    observations: [],
    timeoutMs: scenario.runMs ?? LINE_RUN_MS,
    tickMs: 25,
    review,
    settings,
    waiting: async ({ question, decision, workflowId, workflows, item, told }) => {
      // The Factory says so on the spec's card at its next look at the build: a note for a
      // question the build asked, a mark for one the Factory put to it after the build.
      const note = item?.note ?? "";
      if (
        !item?.asked &&
        note !== WAITING_NOTE &&
        note !== OWNER_NOTE &&
        !note.includes("Agent budget spent")
      )
        return true;
      questions.push({ question, note, afterBuild: item.asked === true, told: told.length });
      if (answer === undefined || questions.length > answers || !decision) return false;
      if (decision.ownerReview) {
        const { identity } = await workflows.projectIdentity(
          (await workflows.readScheduledState(workflowId)).repository,
        );
        const { origin } = await workflows.readScheduledState(workflowId);
        await workflows.control(
          identity,
          workflowId,
          { action: "answer", questionId: decision.id, answer, workOwnerSpecId: origin.specId },
          { kind: "chat", chatId: "owner" },
        );
        return true;
      }
      await workflows.request({
        action: "answer",
        id: workflowId,
        questionId: decision.id,
        answer,
      });
      return true;
    },
  });
  await during?.(agents);
  const result = await running;
  const took = (role, key) =>
    agents.turns.filter((turn) => turn.role === role && (turn.task ?? turn.point) === key).length;
  return { result, agents, questions, took, reviews };
}

/** What the spec's card says while its build waits on a question the build asked. */
const OWNER_NOTE = "The Work Owner needs your input. Reply in the capability chat.";
const WAITING_NOTE = "The build needs your input. Open Delivery to answer.";
const DONE = { reached: "done", quality: { passed: 3, total: 3 }, reviews: 1, repairs: 0 };

describe("Factory line: what it gets past on its own", () => {
  it.each([true, false])(
    "verifies real edits even when final prose is unstructured (tools %s)",
    async (useTools) => {
      const callbacks = {};
      const calls = [];
      const { result, took } = await line({
        codebaseTools: {
          sessionResources(_cwd, files) {
            if (files) callbacks[files.role] = files.submit;
          },
        },
        script: {
          worker({ session }) {
            for (const path of ["a.txt", "b.txt", "c.txt"]) writeIn(session, path);
            if (useTools) {
              try {
                callbacks.worker({ kind: "verdict", decision: "accept", reason: "wrong role" });
              } catch {
                calls.push("denied");
              }
              callbacks.worker({ kind: "result", summary: "All three written." });
              calls.push("submitted");
            }
            return "I wrote the files.";
          },
          verifier({ text }) {
            if (!useTools) return;
            if (text.includes("All three written.")) calls.push("reviewed");
            callbacks.verifier({
              kind: "verdict",
              decision: "accept",
              reason: "Checked contents.",
            });
            return "Looks good.";
          },
        },
      });
      expect(result).toMatchObject(DONE);
      expect(took("worker", "Three files")).toBe(1);
      if (useTools) {
        expect(calls).toEqual(["denied", "submitted", "reviewed"]);
        expect(() => callbacks.worker({ kind: "result", summary: "late" })).toThrow(
          "no longer active",
        );
      }
    },
    LINE_TEST_MS,
  );

  it.each([
    ["nothing goes wrong", {}],
    ["a verifier rejects eight times", { verifier: on("Three files", reject, (t) => t.turn <= 8) }],
    [
      "a verifier returns malformed verdicts eight times",
      { verifier: on("Three files", "It looks fine to me.", (t) => t.turn <= 8) },
    ],
    ["a verifier rejects the work once", { verifier: on("Three files", reject, first) }],
    ["the coordinator's briefings cannot be read", { coordinator: at("stage_start", "no JSON") }],
    [
      "the coordinator's check of a stage cannot be read once",
      { coordinator: at("stage_barrier", "no JSON", first) },
    ],
    [
      "the coordinator sends a stage back for repair once",
      { coordinator: at("stage_barrier", repairStage, first) },
    ],
    [
      "two lanes of a stage change the same file",
      {
        worker: (turn) => {
          if (turn.task !== "Write c.txt") writeIn(turn.session, "shared.txt", `${turn.task}\n`);
        },
      },
    ],
  ])(
    "reaches Done when %s",
    async (_name, script) => {
      const { result, agents } = await line({ script, staged: _name.includes("two lanes") });
      if (!script.coordinator && !_name.includes("two lanes"))
        expect(agents.turns.some((turn) => turn.role === "coordinator")).toBe(false);
      expect(result.note).toBe("");
      expect(result).toMatchObject(DONE);
    },
    LINE_TEST_MS,
  );

  it.each(["worker", "verifier"])(
    "resolves a blocked %s through the Work Owner and consults the person only on request",
    async (role) => {
      const script = {
        [role]: on("Three files", { kind: "question", question: "May we change scope?" }, first),
      };
      const settled = await line({
        script,
        owner: () => ({ kind: "answer", answer: "No. Keep the approved scope." }),
      });
      expect(settled.result).toMatchObject(DONE);
      expect(settled.reviews).toMatchObject([{ role, blocking: true }]);
      expect(settled.questions).toEqual([]);
      const stopped = await line({ script });
      expect(stopped.result.reached).toBe("question");
      expect(stopped.questions).toEqual([
        { question: "May we change scope?", note: OWNER_NOTE, told: 0, afterBuild: false },
      ]);
      const answered = await line({ script, answer: "Keep the approved scope." });
      expect(answered.questions).toHaveLength(1);
      expect(answered.result).toMatchObject(DONE);
      expect(answered.agents.turns.some((turn) => turn.role === "coordinator")).toBe(false);
    },
    LINE_TEST_MS,
  );

  it(
    "keeps repeated requests for a person's authority open without deciding by default",
    async () => {
      const { result, questions } = await line({
        script: {
          worker: on(
            "Three files",
            { kind: "question", question: "May I broaden scope?" },
            (t) => t.turn <= 8,
          ),
        },
        answer: "No",
        answers: 4,
      });
      expect(result.reached).toBe("question");
      expect(questions).toHaveLength(5);
      expect(questions.every(({ told }) => told === 0)).toBe(true);
    },
    LINE_TEST_MS,
  );

  it(
    "gives the Work Owner answer and the verifier's reason to the worker's next turn",
    async () => {
      const prompts = [];
      const { result, took } = await line({
        owner: () => ({ kind: "answer", answer: "The plain one." }),
        script: {
          worker: (turn) => {
            prompts.push(`${turn.task} ${turn.turn}: ${turn.text}`);
            if (turn.task === "Write a.txt" && turn.turn === 1)
              return { kind: "question", question: "Which a?" };
          },
          verifier: on("Write b.txt", reject, first),
          coordinator: at("question", { kind: "answer", answer: "Wrong answer." }),
        },
      });
      expect(result.note).toBe("");
      expect(result).toMatchObject(DONE);
      expect(took("coordinator", "question")).toBe(0);
      expect(prompts.find((text) => text.startsWith("Write a.txt 2:"))).toContain("The plain one.");
      expect(prompts.find((text) => text.startsWith("Write b.txt 2:"))).toContain(reject.reason);
    },
    LINE_TEST_MS,
  );
});

describe("Factory line: where it stops for a person", () => {
  it.each([
    [
      "a worker's process dies every time",
      { script: { worker: on("Three files", crash) } },
      /agent exited with code 1/,
    ],
    [
      "a repair changes nothing",
      {
        script: { worker: on("repair", { kind: "result", summary: "Nothing to change." }) },
        review: askForChanges,
      },
      /Your decision: The repair changed nothing\./,
      true,
    ],
  ])(
    "stops with a question on the spec's card when %s",
    async (_name, scenario, question, afterBuild = false) => {
      const { result, questions } = await line(scenario);
      expect(result.reached).toBe("question");
      expect(result.note).toMatch(question);
      expect(questions).toHaveLength(1);
      expect(questions[0].afterBuild).toBe(afterBuild);
      // A direct request for the person never opens an incident for Relay.
      expect(questions[0].told).toBe(0);
      if (!afterBuild) expect(questions[0].note).toBe(WAITING_NOTE);
    },
    LINE_TEST_MS,
  );

  it(
    "stops at the review limit when the reviewer never approves, with each repair made",
    async () => {
      const { result, took } = await line({ review: askForChanges, settings: { maxReviews: 3 } });
      expect(result).toMatchObject({ reached: "question", reviews: 3, repairs: 2 });
      expect(result.note).toMatch(/still asked for changes after 3 reviews, which is the limit/);
      expect(took("worker", "repair")).toBe(2);
      // The work itself is whole: only the review holds it.
      expect(result.quality).toMatchObject({ passed: 3, total: 3 });
    },
    LINE_TEST_MS,
  );
});

describe("Factory line: going on once a person answers", () => {
  it(
    "asks about each stage the coordinator cannot check, the last one too, and reaches Done",
    async () => {
      const { result, questions } = await line({
        script: { coordinator: () => "no JSON" },
        answer: "Go on.",
      });
      expect(questions.map((asked) => asked.question)).toEqual([
        expect.stringContaining("The coordinator could not check stage 1."),
        // After the last task: the question a build once waited on unseen.
        expect.stringContaining("The coordinator could not check stage 2."),
      ]);
      expect(result).toMatchObject(DONE);
    },
    LINE_TEST_MS,
  );

  it(
    "gets past fifteen unreadable worker responses without asking for retries",
    async () => {
      const { result, questions, took } = await line({
        script: { worker: on("Three files", "I did it.", (turn) => turn.turn <= 15) },
        answer: "Try again.",
      });
      expect(questions).toHaveLength(0);
      expect(took("worker", "Three files")).toBe(16);
      expect(result).toMatchObject(DONE);
    },
    LINE_TEST_MS,
  );

  it(
    "runs the check itself after the verifier accepts, and goes on once the work passes it",
    async () => {
      const feedback = [];
      const { result, questions } = await line({
        script: {
          worker: on("Three files", (turn) => {
            if (turn.turn <= 15) writeIn(turn.session, "broken");
            else removeIn(turn.session, "broken");
            if (turn.turn > 1) feedback.push(turn.text);
          }),
        },
      });
      expect(questions).toHaveLength(0);
      expect(feedback).toHaveLength(15);
      for (const prompt of feedback) {
        expect(prompt).toContain(
          "exited with code 1 when Code60 ran it after the verifier accepted",
        );
        expect(prompt).toContain("The file named broken is in the way.");
      }
      expect(result).toMatchObject(DONE);
    },
    LINE_TEST_MS,
  );

  it(
    "takes the review again when the reviewer failed once",
    async () => {
      let reviews = 0;
      const { result, questions } = await line({
        answer: "Try again.",
        review: async () => {
          reviews += 1;
          if (reviews === 1) throw new Error("The reviewer could not be started.");
          return approve();
        },
      });
      expect(questions).toHaveLength(1);
      expect(reviews).toBe(2);
      expect(result).toMatchObject({ ...DONE, reviews: 2 });
    },
    LINE_TEST_MS,
  );
});

describe("Factory line: a worker that never answers", () => {
  it(
    "asks about the time limit instead of waiting on the worker for ever",
    async () => {
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
      });
      const { result, questions } = await line({
        script: { worker: on("Three files", "hang") },
        settings: { maxMinutes: 1 },
        runMs: CLOCK_RUN_MS,
        during: async (agents) => {
          await vi.waitFor(
            () => expect(agents.turns.some((turn) => turn.task === "Three files")).toBe(true),
            { timeout: TURN_WAIT_MS },
          );
          await vi.advanceTimersByTimeAsync(90_000);
        },
      });
      expect(result.reached).toBe("question");
      expect(questions).toEqual([
        {
          question: expect.stringContaining("Budget spent (1 agent-minute)."),
          note: expect.stringContaining("Agent budget spent"),
          afterBuild: false,
          told: 0,
        },
      ]);
    },
    LINE_TEST_MS,
  );
});

describe("Factory line: a coordinator that always says go on", () => {
  const allow = { kind: "limit", decision: "allow" };

  it(
    "preserves progress when an external provider failure is resolved",
    async () => {
      const { result, questions, took } = await line({
        script: { worker: on("Three files", crash, first) },
        answer: "Provider is back.",
      });
      expect(questions).toHaveLength(1);
      expect(took("worker", "Three files")).toBe(2);
      expect(result).toMatchObject(DONE);
    },
    LINE_TEST_MS,
  );
  it(
    "does not allow a coordinator to force a retry after a provider failure",
    async () => {
      const { result, questions, took } = await line({
        script: { worker: on("Write a.txt", crash), coordinator: at("limit", allow) },
      });
      expect(result.reached).toBe("question");
      expect(questions[0].question).toContain("agent exited with code 1");
      expect(took("coordinator", "limit")).toBe(0);
    },
    LINE_TEST_MS,
  );

  it(
    "stops at the saved time even when the coordinator would allow an extension",
    async () => {
      vi.useFakeTimers({
        shouldAdvanceTime: true,
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
      });
      const { result, questions, took } = await line({
        script: { worker: on("Write c.txt", "hang"), coordinator: at("limit", allow) },
        settings: { maxMinutes: 1 },
        runMs: CLOCK_RUN_MS,
        during: async (agents) => {
          await vi.waitFor(
            () => expect(agents.turns.some((turn) => turn.task === "Write c.txt")).toBe(true),
            { timeout: TURN_WAIT_MS },
          );
          await vi.advanceTimersByTimeAsync(61_000);
        },
      });
      expect(result.reached).toBe("question");
      expect(questions[0].question).toContain("Budget spent (1 agent-minute).");
      expect(took("coordinator", "limit")).toBe(0);
    },
    LINE_TEST_MS,
  );
});
