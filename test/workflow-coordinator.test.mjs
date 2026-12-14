import { describe, expect, it } from "vitest";
import {
  ASSISTANT_QUESTION,
  ASSISTANT_WORKFLOW,
  gradeAssistantAnswer,
  gradeAssistantStatus,
  gradeCoordinator,
  workflowCoordinatorCases,
} from "../scripts/workflow-coordinator.mjs";
import * as contracts from "../src/contracts/index.js";
import { parseWorkflowAgentJson as parse } from "../src/core/workflow-engine.js";

// No model calls: the cases are built and their graders run on written replies.
const written = new Map();
const deps = {
  contracts,
  parse,
  write: async (folder, files) => void written.set(folder, files),
  snapshot: async (folder) => written.get(folder),
  passes: async () => true,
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
  it("covers both prompts with unique case IDs", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...new Set(cases.map(({ promptId }) => promptId))].sort()).toEqual([
      "contract.workflow-assistant",
      "workflow.coordinator",
      "workflow.coordinator-feedback",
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
});
