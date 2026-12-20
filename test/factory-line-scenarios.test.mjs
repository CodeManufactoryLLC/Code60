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
  const running = runFactoryArm(runtime, {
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
      if (!item?.asked && !note.includes("is waiting on a question")) return true;
      questions.push({ question, note, afterBuild: item.asked === true, told: told.length });
      if (answer === undefined || questions.length > answers || !decision) return false;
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
  return { result, agents, questions, took };
}

/** What the spec's card says while its build waits on a question the build asked. */
const WAITING_NOTE = "The build is waiting on a question. Its Work Owner has it.";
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
    [
      "a worker asks something the coordinator can answer",
      {
        worker: on("Write a.txt", { kind: "question", question: "Which a?" }, first),
        coordinator: at("question", { kind: "answer", answer: "The plain one." }),
      },
    ],
    [
      "a worker asks something nobody is there to answer",
      { worker: on("Three files", { kind: "question", question: "Which a?" }, first) },
    ],
    [
      "a verifier asks something nobody is there to answer",
      { verifier: on("Three files", { kind: "question", question: "Which b?" }, first) },
    ],
    ["a worker's process dies once", { worker: on("Three files", crash, first) }],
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
      "a task fails its first tries and the coordinator allows it more",
      {
        worker: on("Write a.txt", crash, (turn) => turn.turn <= 3),
        coordinator: at("limit", { kind: "limit", decision: "allow" }),
      },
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

  it(
    "gives the coordinator's answer and the verifier's reason to the worker's next turn",
    async () => {
      const prompts = [];
      const { result } = await line({
        script: {
          worker: (turn) => {
            prompts.push(`${turn.task} ${turn.turn}: ${turn.text}`);
            if (turn.task === "Write a.txt" && turn.turn === 1)
              return { kind: "question", question: "Which a?" };
          },
          verifier: on("Write b.txt", reject, first),
          coordinator: at("question", { kind: "answer", answer: "The plain one." }),
        },
      });
      expect(result).toMatchObject(DONE);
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
      /Three files did not finish after 5 tries\.\nWhy: agent exited with code 1/,
    ],
    [
      "a worker keeps asking in a run nobody attends",
      { script: { worker: on("Three files", { kind: "question", question: "Which a?" }) } },
      /Three files did not finish[\s\S]*kept asking questions in a run nobody attends/,
    ],
    [
      "a verifier rejects the work every time",
      { script: { verifier: on("Three files", reject) } },
      /Three files did not finish after 5 tries\.\nWhy: The text of the file is wrong\./,
    ],
    [
      "a verifier never gives a verdict that can be read",
      { script: { verifier: on("Three files", "It looks fine to me.") } },
      /Three files did not finish[\s\S]*The verifier did not return a valid verdict\./,
    ],
    [
      "the coordinator keeps sending a stage back for repair",
      { script: { coordinator: at("stage_barrier", repairStage) } },
      /The coordinator's check of stage 1 still fails: Look at a\.txt again\./,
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
      // Each of them is in the list that raises the case Relay is woken for.
      expect(questions[0].told).toBe(1);
      if (!afterBuild) expect(questions[0].note).toBe(WAITING_NOTE);
    },
    LINE_TEST_MS,
  );

  it(
    "stops at the review limit when the reviewer never approves, with each repair made",
    async () => {
      const { result, took } = await line({ review: askForChanges });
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
    "gives a task more tries when asked to, and reaches Done once its worker can be read",
    async () => {
      const { result, questions, took } = await line({
        script: { worker: on("Three files", "I did it.", (turn) => turn.turn <= 15) },
        answer: "Try again.",
      });
      expect(questions).toHaveLength(1);
      expect(questions[0].question).toMatch(/The worker did not return a valid result\./);
      expect(took("worker", "Three files")).toBe(16);
      expect(result).toMatchObject(DONE);
    },
    LINE_TEST_MS,
  );

  it(
    "runs the check itself after the verifier accepts, and goes on once the work passes it",
    async () => {
      const { result, questions } = await line({
        script: {
          // Leaves a file that fails the check until the task has used its first five tries.
          worker: on("Three files", (turn) => {
            if (turn.turn <= 15) writeIn(turn.session, "broken");
            else removeIn(turn.session, "broken");
            return undefined;
          }),
        },
        answer: "Try again.",
      });
      expect(questions).toHaveLength(1);
      expect(questions[0].question).toMatch(
        /The check command "node check\.mjs" exited with code 1 when Code60 ran it after the verifier accepted/,
      );
      expect(questions[0].question).toContain("The file named broken is in the way.");
      expect(result).toMatchObject(DONE);
    },
    LINE_TEST_MS,
  );

  it(
    "takes the review again when the reviewer failed once",
    async () => {
      let reviews = 0;
      const { result, questions } = await line({
        review: async () => {
          reviews += 1;
          if (reviews === 1) throw new Error("The reviewer could not be started.");
          return approve();
        },
      });
      expect(questions).toHaveLength(0);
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
          question: expect.stringContaining("Workflow time limit of 1 minute reached."),
          note: WAITING_NOTE,
          afterBuild: false,
          told: 1,
        },
      ]);
    },
    LINE_TEST_MS,
  );
});

describe("Factory line: a coordinator that always says go on", () => {
  const allow = { kind: "limit", decision: "allow" };

  it(
    "gives a task that cannot pass more tries twice, then asks a person",
    async () => {
      const { result, questions, took } = await line({
        script: { worker: on("Write a.txt", crash), coordinator: at("limit", allow) },
      });
      expect(result.reached).toBe("question");
      expect(questions).toHaveLength(1);
      expect(questions[0].question).toMatch(/T1: Write a\.txt did not finish after 7 tries\./);
      // Three tries of its own and two more for each of the coordinator's two raises.
      expect(took("worker", "Write a.txt")).toBe(7);
      expect(took("coordinator", "limit")).toBe(2);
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
      expect(questions[0].question).toContain("Workflow time limit of 1 minute reached.");
      expect(took("coordinator", "limit")).toBe(0);
    },
    LINE_TEST_MS,
  );
});
