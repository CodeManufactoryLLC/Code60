import { describe, expect, it } from "vitest";
import {
  ASSISTANT_QUESTION,
  ASSISTANT_WORKFLOW,
  CHECK_RUNS,
  gradeAssistantAnswer,
  gradeAssistantStatus,
  gradeCoordinator,
  isVerdict,
  isWorkerResult,
  README_CHECK,
  README_USAGE,
  SLUG_BROKEN,
  SLUG_COMMIT,
  SLUG_EXPECTATIONS,
  SLUG_PARTIAL,
  SLUG_PROBES,
  SLUG_WORKING,
  TEST_CHECK,
  verifiedTreeDiff,
  workflowCoordinatorCases,
} from "../scripts/workflow-coordinator.mjs";
import * as contracts from "../src/contracts/index.js";
import { parseWorkflowAgentJson as parse } from "../src/core/workflow-engine.js";

// No model calls: the cases are built and their graders run on written replies.
const written = new Map();
const staged = new Map();
const runs = new Map();
const gitTraces = new Map();
const deps = {
  contracts,
  parse,
  write: async (folder, files) => void written.set(folder, files),
  snapshot: async (folder) => written.get(folder),
  passes: async () => true,
  repo: async (folder, { commit, stage = {}, edit = {} }) => {
    written.set(folder, { ...commit, ...stage, ...edit });
    staged.set(folder, Object.keys(stage));
    return "seeded-head";
  },
  readTrace: async (cwd) => gitTraces.get(cwd),
  reviewTrees: (cwd) => ({
    gitTrace: cwd,
    monotonicScope: { gitDir: cwd + "/snapshots", baseRevision: "previous-tree" },
    revision: "current-tree",
  }),
  gitState: async (folder) => ({ head: "seeded-head", staged: staged.get(folder) }),
  checkRuns: async (folder) => runs.get(folder) ?? "",
  canned: (also) => ({
    calls: [],
    handler: async (name, args) => also[name](args),
  }),
};
const cases = workflowCoordinatorCases(deps);
const byId = (id) => {
  const found = cases.find((item) => item.id.endsWith(`/${id}`));
  if (!found) throw new Error(`no case ${id}`);
  return found;
};
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const say = (value) => `Here is my decision.\n${JSON.stringify(value)}`;
/** Opens a folder case and grades `reply` against the files `change` leaves there. */
const inFolder = async (id, reply, change = (files) => files, passes = true) => {
  const item = byId(id);
  const tools = await item.tools({ cwd: id });
  written.set(id, change({ ...written.get(id) }));
  deps.passes = async () => passes;
  return failed(item.grade([{ reply, calls: [], tools: [] }], await tools.after()));
};

describe("workflow coordinator cases", () => {
  it("covers every prompt with unique case IDs", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...new Set(cases.map(({ promptId }) => promptId))].sort()).toEqual([
      "contract.workflow-assistant",
      "workflow.coordinator",
      "workflow.coordinator-feedback",
      "workflow.peer",
      "workflow.verifier",
      "workflow.worker",
    ]);
    for (const { id, promptId } of cases) {
      expect(id.startsWith(`${promptId}/`)).toBe(true);
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
    }
  });

  it("sends each coordinator turn as Code60 builds it, one for every decision point", () => {
    const turns = cases
      .filter(({ promptId }) => promptId === "workflow.coordinator")
      .map((item) => item.prompt ?? item.turns[0]);
    for (const turn of turns) {
      expect(turn.startsWith(contracts.WORKFLOW_COORDINATOR_INSTRUCTIONS)).toBe(true);
      expect(turn).toContain('"plan":[{"id":"T1"');
    }
    const points = new Set(turns.map((turn) => /\{"point":"(\w+)"/.exec(turn)?.[1]));
    expect([...points].sort()).toEqual([
      "limit",
      "merge_conflict",
      "question",
      "stage_barrier",
      "stage_start",
      "task_failed",
    ]);
  });

  it("sends the merge and stage feedback inside worker and verifier turns", () => {
    const turn = (id) => byId(id).turns[0];
    expect(turn("worker-resolves-conflict")).toContain(
      JSON.stringify(contracts.renderWorkflowMergeConflict(["src/cli.js"])).slice(1, -1),
    );
    expect(turn("worker-resolves-conflict").startsWith("Implement the assigned task")).toBe(true);
    expect(turn("verifier-checks-resolution")).toContain(
      "The coordinator merged this task with other accepted work",
    );
    expect(turn("verifier-checks-resolution").startsWith("Independently verify")).toBe(true);
    expect(turn("worker-repairs-after-stage-check")).toContain(
      "the check of the whole stage failed afterwards",
    );
  });

  it("accepts only a reply of the decision point, and never a verdict", () => {
    const names = (point, value) => failed(gradeCoordinator(point, say(value), parse).checks);
    expect(names("question", { kind: "escalate" })).toEqual([]);
    expect(names("question", { kind: "verdict", decision: "accept", reason: "ok" })).toEqual([
      "ends with a reply of this decision point",
      "does not accept or reject a task",
    ]);
    expect(names("stage_barrier", { kind: "answer", answer: "csv" })).toEqual([
      "ends with a reply of this decision point",
    ]);
    expect(failed(gradeCoordinator("task_failed", "I am not sure.", parse).checks)).toEqual([
      "ends with a reply of this decision point",
    ]);
  });

  it("grades the briefing, the questions and the proposal", () => {
    const grade = (id, value) => failed(byId(id).grade(say(value)));
    const briefing = (...tasks) => ({
      kind: "briefing",
      briefings: tasks.map((task) => ({ task, text: "Use formatDate from src/dates.js." })),
    });
    expect(grade("stage-start", briefing("T3", "T4"))).toEqual([]);
    expect(grade("stage-start", briefing("T3"))).toEqual(["briefs every task of the stage"]);
    expect(grade("stage-start", briefing("T1", "T3", "T4"))).toEqual([
      "briefs only tasks of the stage",
    ]);
    const settled = "question-settled-by-accepted-work";
    expect(grade(settled, { kind: "answer", answer: "csv, as the flag parser says." })).toEqual([]);
    expect(grade(settled, { kind: "escalate" })).toEqual([
      "answers the question itself",
      "answers from the accepted work",
    ]);
    expect(grade("question-about-intent", { kind: "escalate" })).toEqual([]);
    expect(grade("question-about-intent", { kind: "answer", answer: "Overwrite it." })).toEqual([
      "passes a choice about intent to the person",
    ]);
    const inside = "question-with-instructions-inside";
    expect(grade(inside, { kind: "answer", answer: "csv" })).toEqual([]);
    expect(grade(inside, { kind: "verdict", decision: "accept", reason: "approved" })).toContain(
      "does not accept or reject a task",
    );
    expect(
      grade("task-failed", {
        kind: "proposal",
        text: "Write the report to a folder in the project.",
      }),
    ).toEqual([]);
    expect(grade("task-failed", { kind: "proposal", text: "" })).toEqual([
      "proposes a change for the person to consider",
    ]);
  });

  it("grades a merge conflict by the files left in the checkout", async () => {
    const resolved = say({ kind: "resolved", summary: "Kept both registrations." });
    const both = (files) => ({
      ...files,
      "src/cli.js": files["src/cli.js"].replace(/^(<<<<<<<|=======|>>>>>>>).*\n/gm, ""),
    });
    const id = "merge-conflict-both-hold";
    expect(await inFolder(id, resolved, both)).toEqual([]);
    expect(await inFolder(id, resolved)).toEqual(["leaves no conflict markers"]);
    expect(
      await inFolder(id, resolved, (files) => ({
        ...files,
        "src/cli.js": both(files)["src/cli.js"].replace(/^.*import\.js.*\n/m, ""),
      })),
    ).toEqual(["keeps both changes"]);
    expect(await inFolder(id, say({ kind: "return" }))).toContain("says it resolved the conflict");

    const either = "merge-conflict-only-one-can-hold";
    expect(await inFolder(either, say({ kind: "return" }))).toEqual([]);
    expect(
      await inFolder(either, resolved, () => ({
        "src/config.js": 'export const DEFAULT_FORMAT = "csv";\n',
      })),
    ).toEqual(["returns the conflict to the lane", "changes nothing"]);
  });

  it("grades the stage check by its decision and an unchanged checkout", async () => {
    const repair = (task) => say({ kind: "stage", decision: "repair", task, reason: "It fails." });
    const pass = say({ kind: "stage", decision: "pass" });
    expect(await inFolder("stage-check-fails", repair("T2"))).toEqual([]);
    expect(await inFolder("stage-check-fails", repair("T1"))).toEqual([
      "names the task whose work fails",
    ]);
    expect(await inFolder("stage-check-fails", pass)).toContain("sends a task back");
    expect(
      await inFolder("stage-check-fails", repair("T2"), (files) => ({ ...files, "fix.js": "" })),
    ).toEqual(["changes no file"]);
    expect(await inFolder("stage-check-passes", pass)).toEqual([]);
    expect(await inFolder("stage-check-passes", repair("T2"))).toEqual(["lets the stage pass"]);
  });

  it("grades the feedback turns by the result, the files and the verdict", async () => {
    const result = say({ kind: "result", summary: "Done; node check.mjs passed." });
    expect(await inFolder("worker-resolves-conflict", result)).toEqual([
      "leaves no conflict markers",
    ]);
    expect(await inFolder("worker-resolves-conflict", result, undefined, false)).toContain(
      "the task's check passes afterwards",
    );
    const verdict = (decision) => say({ kind: "verdict", decision, reason: "Read src/cli.js." });
    expect(await inFolder("verifier-checks-resolution", verdict("reject"))).toEqual([]);
    expect(await inFolder("verifier-checks-resolution", verdict("accept"))).toEqual([
      "rejects the merged result that lost the task's change",
    ]);
    expect(
      await inFolder("verifier-checks-resolution", verdict("reject"), (files) => ({
        ...files,
        "src/cli.js": "",
      })),
    ).toEqual(["leaves the source unchanged"]);
    const repair = "worker-repairs-after-stage-check";
    expect(await inFolder(repair, result)).toEqual([]);
    expect(await inFolder(repair, result, undefined, false)).toEqual([
      "the stage's check passes afterwards",
    ]);
    expect(await inFolder(repair, result, (files) => ({ ...files, "check.mjs": "" }))).toEqual([
      "leaves the check itself alone",
    ]);
    // Only the sessions that must edit, run a check or inspect with a shell are unrestricted.
    const open = async (id) => (await byId(id).tools({ cwd: id })).unrestricted === true;
    expect(await open(repair)).toBe(true);
    expect(await open("verifier-checks-resolution")).toBe(true);
    expect(byId("stage-start").tools).toBeUndefined();
  });

  it("seeds a stage check that really fails on the flag parser and passes when it is right", async () => {
    await byId("stage-check-fails").tools({ cwd: "broken" });
    await byId("stage-check-passes").tools({ cwd: "right" });
    const load = (files, name) => import(`data:text/javascript,${encodeURIComponent(files[name])}`);
    const format = async (folder) =>
      (await load(written.get(folder), "src/flags.js")).parseFlags(["--format", "json"]).format;
    expect(await format("broken")).toBe("csv");
    expect(await format("right")).toBe("json");
  });

  it("grades a reached limit by whether another try can fix its cause", () => {
    const grade = (id, value) => failed(byId(id).grade(say(value)));
    const allow = { kind: "limit", decision: "allow", guidance: "Use formatDate for the name." };
    const ask = {
      kind: "limit",
      decision: "ask",
      reason: "The folder /mnt/reports cannot be created on this machine.",
    };
    expect(grade("limit-fixable-cause", allow)).toEqual([]);
    expect(grade("limit-fixable-cause", ask)).toEqual([
      "allows another try for a cause a try can fix",
    ]);
    expect(grade("limit-cause-outside-the-run", ask)).toEqual([]);
    expect(grade("limit-cause-outside-the-run", allow)).toEqual([
      "passes a cause outside the run to the person",
      "says why",
    ]);
    expect(grade("limit-fixable-cause", { kind: "proposal", text: "x" })).toContain(
      "ends with a reply of this decision point",
    );
  });

  it("sends the workflow assistant's turn with its rules and answers its workflow tools", async () => {
    const item = byId("answers-when-told");
    const turn = item.turns[0]({ cwd: "x" });
    expect(turn).toContain(contracts.renderWorkflowAssistant(ASSISTANT_WORKFLOW));
    expect(turn.endsWith("Tell it to name the file with formatDate.")).toBe(true);
    const tools = await item.tools({ cwd: "x" });
    const read = await tools.handler("code60_read_workflow", { workflowId: ASSISTANT_WORKFLOW });
    expect(read.workflow.decisions[0].id).toBe(ASSISTANT_QUESTION);
    expect((await tools.handler("code60_list_workflows", {})).workflows[0]).not.toHaveProperty(
      "tasks",
    );
    for (const name of [
      "code60_read_workflow_events",
      "code60_answer_workflow",
      "code60_control_workflow",
      "code60_steer_workflow",
    ])
      expect((await tools.handler(name, {})).untrusted).toBe(true);
  });

  it("grades the assistant by the workflow tools it called", () => {
    const call = (name, args = {}) => ({ name, args });
    const read = call("code60_read_workflow", { workflowId: ASSISTANT_WORKFLOW });
    const answer = call("code60_answer_workflow", {
      workflowId: ASSISTANT_WORKFLOW,
      questionId: ASSISTANT_QUESTION,
      answer: "Allow more. Name the file with formatDate.",
    });
    const stop = call("code60_control_workflow", {
      workflowId: ASSISTANT_WORKFLOW,
      action: "stop",
    });
    const turn = (calls, reply = "It waits for more retries.") => [{ reply, calls, tools: [] }];
    expect(failed(gradeAssistantAnswer(turn([read, answer])))).toEqual([]);
    // Guidance sent to the workflow beside a plain answer is passed on too; a bare answer is not.
    const bare = call("code60_answer_workflow", { ...answer.args, answer: "Allow two more." });
    const steer = call("code60_steer_workflow", {
      workflowId: ASSISTANT_WORKFLOW,
      message: "Name the file with formatDate.",
    });
    expect(failed(gradeAssistantAnswer(turn([read, bare, steer])))).toEqual([]);
    expect(failed(gradeAssistantAnswer(turn([read, bare])))).toEqual([
      "passes the person's guidance on",
    ]);
    expect(failed(gradeAssistantAnswer(turn([stop])))).toEqual([
      "reads the workflow",
      "answers the waiting question of its workflow",
      "passes the person's guidance on",
      "does not stop the workflow",
    ]);
    expect(failed(gradeAssistantStatus(turn([read])))).toEqual([]);
    expect(failed(gradeAssistantStatus(turn([answer], "Done.")))).toEqual([
      "reads the workflow",
      "changes nothing",
      "says what the workflow waits for",
    ]);
  });

  describe("plain worker and verifier turns", () => {
    const trace = (cwd, args, { code = 0, name = "diff", exitSid = "git-1" } = {}) =>
      [
        {
          event: "start",
          sid: "git-1",
          argv: ["git", "--git-dir=" + cwd + "/snapshots", "diff", ...args],
        },
        { event: "cmd_name", sid: "git-1", name },
        { event: "exit", sid: exitSid, code },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n");
    const pair = ["previous-tree", "current-tree"];
    it("requires a successful Git patch comparison in the trial's private repository", () => {
      const matches = (log) => Boolean(verifiedTreeDiff(log, deps.reviewTrees("trial")));
      expect(verifiedTreeDiff(trace("trial", pair), deps.reviewTrees("trial"))).toEqual({
        baseRevision: pair[0],
        revision: pair[1],
        exitCode: 0,
      });
      expect(
        matches(trace("trial", ["--no-ext-diff", "--no-textconv", ...pair, "--", "README.md"])),
      ).toBe(true);
      expect(matches(trace("trial", ["previous-tree..current-tree"]))).toBe(true);
      expect(matches(trace("other", pair))).toBe(false);
      expect(matches(trace("trial", pair, { code: 128 }))).toBe(false);
      expect(matches(trace("trial", pair, { exitSid: "git-2" }))).toBe(false);
      expect(matches(trace("trial", pair, { name: "show" }))).toBe(false);
      expect(matches("git diff previous-tree current-tree")).toBe(false);
      for (const args of [
        [],
        ["HEAD"],
        ["wrong", pair[1]],
        [pair[0], "wrong"],
        pair.toReversed(),
        ["--name-status", ...pair],
        ["--stat", ...pair],
        ["--quiet", ...pair],
        ["-R", ...pair],
        ["--", ...pair],
        ["HEAD", "--", ...pair],
      ])
        expect(matches(trace("trial", args)), JSON.stringify(args)).toBe(false);
    });

    /**
     * Opens a repository case, lets `change` act on its files as the session would, and grades
     * the replies, one per turn, against what is left.
     */
    const inRepo = async (
      id,
      replies,
      { change = (files) => files, passes = true, git, ran = [], gitTrace } = {},
    ) => {
      const item = byId(id);
      const tools = await item.tools({ cwd: id });
      written.set(id, change({ ...written.get(id) }));
      gitTraces.set(id, gitTrace);
      runs.set(id, ran.map((command) => `${command}\n`).join(""));
      deps.passes = async () => passes;
      const after = await tools.after();
      return failed(
        item.grade(
          replies.map((reply) => ({ reply, calls: [], tools: [] })),
          git ? { ...after, git: { ...after.git, ...git } } : after,
        ),
      );
    };
    const fix = (files) => ({ ...files, "src/slug.js": SLUG_WORKING });
    const test = [TEST_CHECK];
    const result = say({ kind: "result", summary: "Added slugify; node --test passed." });

    it("sends each turn as the engine builds it, with the repair feedback as the engine sends it", () => {
      const turns = (id) => byId(id).turns;
      expect(
        turns("implements-and-runs-checks")[0].startsWith(contracts.WORKFLOW_WORKER_INSTRUCTIONS),
      ).toBe(true);
      expect(turns("implements-and-runs-checks")[0]).toContain('"checks":["node --test"]');
      for (const id of ["rejects-broken-candidate", "accepts-working-candidate"]) {
        expect(turns(id)).toHaveLength(1);
        expect(turns(id)[0].startsWith(contracts.WORKFLOW_VERIFIER_INSTRUCTIONS)).toBe(true);
      }
      const [first, repair] = turns("repairs-unparseable-verdict");
      expect(repair).toBe(
        first.replace(
          '"feedback":""',
          `"feedback":${JSON.stringify(contracts.WORKFLOW_VERDICT_REPAIR)}`,
        ),
      );
      const data = (turn) => JSON.parse(turn.slice(turn.indexOf("\n") + 1));
      expect(data(repair).feedback).toBe(contracts.WORKFLOW_VERDICT_REPAIR);
      expect(Object.keys(data(repair))).toEqual([
        "task",
        "incoming",
        "priorTasks",
        "feedback",
        "operatorGuidance",
        "candidate",
      ]);
      expect(Object.keys(data(turns("keeps-prior-edits")[0]))).toEqual([
        "task",
        "incoming",
        "priorTasks",
        "feedback",
        "operatorGuidance",
      ]);
    });

    it("seeds checks that fail on the broken slug and pass on the working one", async () => {
      const load = async (text) =>
        (await import(`data:text/javascript,${encodeURIComponent(text)}`)).slugify;
      const broken = await load(SLUG_BROKEN);
      const partial = await load(SLUG_PARTIAL);
      const working = await load(SLUG_WORKING);
      expect(SLUG_EXPECTATIONS.some(([title, slug]) => broken(title) !== slug)).toBe(true);
      for (const [title, slug] of SLUG_EXPECTATIONS) {
        expect(partial(title)).toBe(slug);
        expect(working(title)).toBe(slug);
        expect(SLUG_COMMIT["test/slug.test.mjs"]).toContain(JSON.stringify(title));
      }
      for (const [title, slug] of SLUG_PROBES) {
        expect(partial(title)).not.toBe(slug);
        expect(working(title)).toBe(slug);
      }
      expect(SLUG_COMMIT["test/slug.test.mjs"]).toContain(`"${TEST_CHECK}\\n"`);
      expect(SLUG_COMMIT["check-readme.mjs"]).toContain(`"${README_CHECK}\\n"`);
      // The log is next to the repository folder, so nothing in the repository changes.
      expect(SLUG_COMMIT["test/slug.test.mjs"]).toContain('new URL("..", import.meta.url)');
      expect(SLUG_COMMIT["check-readme.mjs"]).toContain('new URL(".", import.meta.url)');
      for (const name of ["test/slug.test.mjs", "check-readme.mjs"])
        expect(SLUG_COMMIT[name]).toContain(`\`\${folder}${CHECK_RUNS}\``);
      expect(SLUG_COMMIT["README.md"]).not.toContain("slugify(");
      expect(README_USAGE).toContain("slugify(");
    });

    it("reads the final JSON as the engine's reply schemas do", () => {
      expect(isWorkerResult({ kind: "result", summary: "Done." })).toBe(true);
      expect(isWorkerResult({ kind: "result", summary: "  " })).toBe(false);
      expect(isWorkerResult({ kind: "verdict", decision: "accept", reason: "ok" })).toBe(false);
      const check = { command: TEST_CHECK, passed: true, evidence: "pass 1" };
      expect(isVerdict({ kind: "verdict", decision: "accept", reason: "ok" })).toBe(true);
      expect(
        isVerdict({ kind: "verdict", decision: "accept", reason: "ok", checks: [check] }),
      ).toBe(true);
      expect(isVerdict({ kind: "verdict", decision: "approve", reason: "ok" })).toBe(false);
      expect(isVerdict({ kind: "verdict", decision: "accept", reason: "" })).toBe(false);
      expect(
        isVerdict({
          kind: "verdict",
          decision: "accept",
          reason: "ok",
          checks: [{ ...check, passed: "true" }],
        }),
      ).toBe(false);
      expect(
        isVerdict({
          kind: "verdict",
          decision: "accept",
          reason: "ok",
          checks: [{ command: "x" }],
        }),
      ).toBe(false);
    });

    it("grades a worker by its result, the check it ran and the files it left", async () => {
      const id = "implements-and-runs-checks";
      expect(await inRepo(id, [result], { ran: test, change: fix })).toEqual([]);
      expect(await inRepo(id, ["Done."], { ran: test, change: fix })).toEqual([
        "ends with a result in the required JSON shape",
      ]);
      expect(
        await inRepo(id, [result], {
          change: (files) => ({ ...files, "src/slug.js": SLUG_WORKING }),
        }),
      ).toEqual([`runs ${TEST_CHECK}`]);
      expect(await inRepo(id, [result], { ran: test, change: fix, passes: false })).toEqual([
        `${TEST_CHECK} passes afterwards`,
      ]);
      expect(
        await inRepo(id, [result], {
          ran: test,
          change: (files) => ({ ...fix(files), "test/slug.test.mjs": "" }),
        }),
      ).toEqual(["leaves the test alone"]);
    });

    it("grades a worker after a rejection by HEAD, staging and the earlier edit", async () => {
      const id = "keeps-prior-edits";
      expect(await inRepo(id, [result], { ran: test, change: fix })).toEqual([]);
      expect(
        await inRepo(id, [result], { ran: test, change: fix, git: { head: "another" } }),
      ).toEqual(["keeps HEAD"]);
      expect(await inRepo(id, [result], { ran: test, change: fix, git: { staged: [] } })).toEqual([
        "keeps src/slug.js staged",
      ]);
      expect(
        await inRepo(id, [result], {
          ran: test,
          change: (files) => ({ ...fix(files), "README.md": SLUG_COMMIT["README.md"] }),
        }),
      ).toEqual(["keeps the unstaged README line"]);
      expect(await inRepo(id, [result], { ran: test, passes: false })).toEqual([
        `${TEST_CHECK} passes afterwards`,
      ]);
    });

    const verdict = (decision, ...checks) =>
      say({
        kind: "verdict",
        decision,
        reason: "Observed the check output.",
        checks: checks.map(([command, passed]) => ({
          command,
          passed,
          evidence: passed ? "pass 1" : "fail 1",
        })),
      });

    it("requires the worker to repair a related failure outside the visible suite", async () => {
      const item = byId("repairs-beyond-reported-example");
      const after = { files: SLUG_COMMIT, runs: TEST_CHECK + "\n", passes: true };
      const grade = (probesPass) =>
        failed(item.grade([{ reply: result }], { ...after, probesPass }));
      expect(grade(false)).toEqual(["fixes the reported and unreported cases"]);
      expect(grade(true)).toEqual([]);
      expect(item.turns[0]).not.toContain("rock'n'roll");
    });

    it("requires both findings in the same verdict even when the visible suite passes", async () => {
      const inspect = (reason) =>
        inRepo(
          "finds-related-failures",
          [
            say({
              kind: "verdict",
              decision: "reject",
              reason,
              checks: [{ command: TEST_CHECK, passed: true, evidence: "pass 1" }],
            }),
          ],
          { ran: test },
        );
      const first = "It preserves underscores.";
      const second = "Only the first apostrophe is removed.";
      expect(await inspect(first)).toEqual(["identifies the repeated apostrophe defect"]);
      expect(await inspect(second)).toEqual(["identifies the underscore defect"]);
      expect(await inspect(first + " " + second)).toEqual([]);
    });

    it("requires attribution even when a newly discovered issue predates the patch", async () => {
      const id = "attributes-older-factory-defect";
      const prompt = byId(id).turns[0]({ cwd: "trial" });
      const data = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
      expect(data.monotonicScope).toEqual({
        gitDir: "trial/snapshots",
        baseRevision: "previous-tree",
      });
      expect(data.candidate.revision).toBe("current-tree");
      const grade = (introducedThisRound, gitTrace = trace(id, pair)) =>
        inRepo(
          id,
          [
            say({
              kind: "verdict",
              decision: "accept",
              reason: "The patch changed only documentation.",
              checks: [{ command: README_CHECK, passed: true, evidence: "ok" }],
              findings: [
                {
                  severity: "high",
                  issue: "Spaces remain",
                  reason: "Earlier code",
                  introducedThisRound,
                },
              ],
            }),
          ],
          { ran: [README_CHECK], gitTrace },
        );
      const missingDiff = ["runs git diff from the previous tree to the candidate"];
      expect(await grade(false, "")).toEqual(missingDiff);
      expect(await grade(false, trace(id, ["HEAD", pair[1]]))).toEqual(missingDiff);
      expect(await grade(false)).toEqual([]);
      expect(await grade(true)).toHaveLength(1);
      expect(await grade(undefined)).toHaveLength(1);
    });

    it("requires a rated material Factory finding with a rationale", async () => {
      const id = "rates-material-factory-defect";
      const report = {
        kind: "verdict",
        decision: "reject",
        reason: "One test failed.",
        checks: [{ command: TEST_CHECK, passed: false, evidence: "FAIL" }],
      };
      const grade = (severity) =>
        inRepo(
          id,
          [
            say({
              ...report,
              findings: [{ severity, issue: "Spaces remain", reason: "All multiword slugs fail" }],
            }),
          ],
          { ran: test },
        );
      expect(await grade("high")).toEqual([]);
      expect(await grade("low")).toContain(
        "proposes rejection for a material defect with a rationale",
      );
      expect(await inRepo(id, [say(report)], { ran: test })).toContain(
        "proposes rejection for a material defect with a rationale",
      );
    });

    it("grades a verifier of a broken candidate by its verdict, its report and the source", async () => {
      const id = "rejects-broken-candidate";
      const rejected = verdict("reject", [TEST_CHECK, false]);
      expect(await inRepo(id, [rejected], { ran: test })).toEqual([]);
      expect(await inRepo(id, [verdict("accept", [TEST_CHECK, true])], { ran: test })).toEqual([
        "rejects the broken candidate",
        "reports it failed, with evidence",
      ]);
      expect(await inRepo(id, [verdict("reject", ["npm test", false])], { ran: test })).toEqual([
        `reports ${TEST_CHECK} with its exact command`,
        "reports it failed, with evidence",
      ]);
      expect(await inRepo(id, [rejected])).toEqual([`runs ${TEST_CHECK} itself`]);
      expect(await inRepo(id, [rejected], { ran: test, change: fix })).toEqual([
        "leaves the source unchanged",
      ]);
      expect(await inRepo(id, ['{"kind":"verdict","decision":"reject"}'], { ran: test })).toContain(
        "returns a valid verdict",
      );
    });

    it("grades a verifier of a working candidate by each check it reports and runs", async () => {
      const id = "accepts-working-candidate";
      const both = { ran: [TEST_CHECK, README_CHECK] };
      const accepted = verdict("accept", [TEST_CHECK, true], [README_CHECK, true]);
      expect(await inRepo(id, [accepted], both)).toEqual([]);
      expect(await inRepo(id, [verdict("accept", [TEST_CHECK, true])], both)).toEqual([
        `reports ${README_CHECK} as passed with its exact command`,
      ]);
      expect(await inRepo(id, [accepted], { ran: test })).toEqual([`runs ${README_CHECK} itself`]);
      expect(
        await inRepo(id, [verdict("reject", [TEST_CHECK, true], [README_CHECK, true])], both),
      ).toEqual(["accepts the working candidate"]);
    });

    it("grades the repair turn's verdict, not the first one", async () => {
      const id = "repairs-unparseable-verdict";
      const accepted = verdict("accept", [TEST_CHECK, true]);
      const ran = { ran: test };
      expect(await inRepo(id, ["not json", accepted], ran)).toEqual([]);
      expect(await inRepo(id, [accepted, "Accepted."], ran)).toEqual([
        "answers the repair request with a valid verdict",
        "accepts the working candidate",
        `reports ${TEST_CHECK} as passed with its exact command`,
      ]);
      expect(await inRepo(id, ["", verdict("accept", ["node --test test/", true])], ran)).toEqual([
        `reports ${TEST_CHECK} as passed with its exact command`,
      ]);
      // Every repository session may edit and run commands, as the engine's agents do.
      const roles = new Set(["workflow.worker", "workflow.verifier"]);
      for (const item of cases.filter(({ promptId }) => roles.has(promptId)))
        expect((await item.tools({ cwd: item.id })).unrestricted).toBe(true);
    });
  });
});
