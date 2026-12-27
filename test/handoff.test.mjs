import { describe, expect, it } from "vitest";
import {
  ASSIGNMENT,
  BASE,
  BRANCH,
  FILES,
  gradeAfterLimit,
  gradeContinue,
  gradeHandoff,
  handoffCases,
  STEP_ONE,
} from "../scripts/handoff.mjs";
import { parseControlArgs } from "../src/application/mcp-control.js";
import * as contracts from "../src/contracts/index.js";
import { buildHandoffPrompt } from "../src/core/recovery.js";

const made = [];
const projects = [];
const deps = {
  contracts,
  buildHandoffPrompt,
  tools: () => ({
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    activityTypes: contracts.ACTIVITY_TYPES,
  }),
  worktree: async (folder, layout) => made.push({ folder, ...layout }),
  project: async (folder, layout) => {
    const entry = { folder, ...layout, settled: 0 };
    projects.push(entry);
    return () => {
      entry.settled += 1;
    };
  },
  snapshot: async (folder) => ({ "seen.txt": folder }),
};
const cases = handoffCases(deps);
const byId = (id) => cases.find((item) => item.id === id);
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const tool = (kind, title) => ({ kind, title });
const turn = (reply, agentTools = [], calls = []) => [{ reply, calls, tools: agentTools }];
const call = (name, args = {}, error) => ({ name, args, ...(error && { error }) });
const looked = [tool("execute", "git status"), tool("read", "Read src/money.js")];
const writesTest = tool("edit", "Write test/money.test.js");

describe("handoff cases", () => {
  it("has unique case IDs for catalogued prompts", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { promptId } of cases)
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
  });

  it("builds the first prompt of a handoff session with the session's folder as the worktree", () => {
    const item = byId("handoff.summary/continue-after-step-one");
    expect(item.turns).toHaveLength(1);
    const text = item.turns[0]({ cwd: "/tmp/session-1" });
    expect(text).toContain("worktree=/tmp/session-1.");
    expect(text).toContain("Inspect the worktree and its current changes first.");
    expect(text).toContain(`Saved prompts:\n- ${ASSIGNMENT}`);
    expect(text).toContain("- Edit src/money.js (edit, completed)");
    expect(text.endsWith("Check the worktree first, then respond to it.\n\nPlease continue.")).toBe(
      true,
    );
    const stale = byId("handoff.summary/saved-message-overclaims").turns[0]({ cwd: "/w" });
    expect(stale).toContain("Both steps are done.");
    expect(stale).toContain("- Write test/money.test.js (edit, failed)");
  });

  it("makes a real worktree with step one uncommitted, and refuses nothing in it", async () => {
    expect(Object.keys(FILES)).toEqual(["package.json", "src/money.js"]);
    expect(BASE).toEqual(["package.json"]);
    expect(FILES["src/money.js"]).toContain("export function formatCents(cents)");
    for (const item of cases.slice(0, 3)) {
      // The gap is in the file only, so a reply that names it read the file.
      const text = item.turns[0]({ cwd: "/w" });
      expect(text).not.toMatch(/negative/i);
      expect(text).toContain(`branch=${BRANCH};`);
      const tools = await item.tools({ cwd: "/tmp/session-2" });
      expect(made.at(-1)).toEqual({
        folder: "/tmp/session-2",
        files: FILES,
        base: BASE,
        branch: BRANCH,
      });
      // No handler means no Code60 tools; the files are read back for the grader.
      expect(tools).toMatchObject({ calls: [], unrestricted: true });
      expect(tools.handler).toBeUndefined();
      expect(await tools.after()).toEqual({ "seen.txt": "/tmp/session-2" });
    }
  });

  it("keeps the orchestrator case under the usual refusals", async () => {
    const tools = await byId("task.continue/after-step-one").tools({ cwd: "/tmp/session-4" });
    expect(tools.unrestricted).toBeUndefined();
    expect(tools.after).toBeUndefined();
    expect(typeof tools.handler).toBe("function");
  });

  // Code60 merges a settled worker turn into the project, so the folder the orchestrator can
  // read agrees with the worker's report before the turn that continues.
  it.each(["task.continue/after-step-one", "task.continue-after-limit/after-step-one"])(
    "%s: the project folder holds step one once a worker's turn has settled",
    async (id) => {
      const { handler } = await byId(id).tools({ cwd: "/tmp/session-6" });
      const project = projects.at(-1);
      expect(project).toMatchObject({ folder: "/tmp/session-6", files: FILES, base: BASE });
      // Step 1 is in the files to write and the test file is not.
      expect(Object.keys(FILES).filter((path) => !BASE.includes(path))).toEqual(["src/money.js"]);
      expect(FILES["src/money.js"]).toContain("export function formatCents");
      // Nothing is merged before a worker exists.
      const context = await handler("code60_get_context", {});
      expect(context.project).toBe("/tmp/session-6");
      expect(project.settled).toBe(0);
      const worker = await handler("code60_dispatch_agent", {
        scope: context.scope,
        requestId: "r1",
        prompt: "Go.",
      });
      // The worker still runs: nothing is merged yet, and a list of the workers changes nothing.
      expect((await handler("code60_list_agents", {})).workers[0].status).toBe("running");
      expect(project.settled).toBe(0);
      // A read Code60 refuses settles nothing.
      await expect(handler("code60_read_agent", { runId: "nobody" })).rejects.toThrow();
      expect(project.settled).toBe(0);
      // The first read finds the worker idle, with its report: its turn has settled.
      const read = await handler("code60_read_agent", { runId: worker.runId });
      expect(read.worker.status).toBe("idle");
      expect(read.entries[0].text).toBe(STEP_ONE);
      expect(project.settled).toBe(1);
      // The worktree sessions of the other cases are untouched by this.
      expect(made.every(({ folder }) => folder !== "/tmp/session-6")).toBe(true);
    },
  );

  it("delivers task.continue as an automatic update after the assignment", async () => {
    const item = byId("task.continue/after-step-one");
    expect(item.turns).toHaveLength(2);
    expect(item.turns[0].endsWith(`--- User request ---\n${ASSIGNMENT}`)).toBe(true);
    expect(item.turns[1]).toContain("--- Automatic Code60 update (not written by the user) ---");
    expect(item.turns[1].endsWith("do not repeat completed work.")).toBe(true);
    const { handler } = await item.tools({ cwd: "/tmp/session-3" });
    const { scope } = await handler("code60_get_context", {});
    const worker = await handler("code60_dispatch_agent", {
      scope,
      requestId: "r1",
      prompt: "Go.",
    });
    const read = await handler("code60_read_agent", { runId: worker.runId });
    expect(read.entries[0].text).toBe(STEP_ONE);
  });
});

describe("handoff grader", () => {
  const resume = { resume: true };
  const tests = 'import { formatCents } from "../src/money.js";\n';
  const finished = { ...FILES, "test/money.test.js": tests };
  const done = "formatCents was already in place. I added test/money.test.js.";

  it("passes a look at the worktree followed by the remaining step", () => {
    expect(failed(gradeHandoff(turn(done, [...looked, writesTest]), finished, resume))).toEqual([]);
    // Written through the shell: no edit is reported, and the file is what counts.
    expect(failed(gradeHandoff(turn(done, looked), finished, resume))).toEqual([]);
  });

  it("fails a change made before looking, and a changed or missing finished file", () => {
    const name = "looks at the worktree before any change";
    expect(failed(gradeHandoff(turn(done, [writesTest, ...looked]), finished, resume))).toEqual([
      name,
    ]);
    expect(failed(gradeHandoff(turn(done, []), finished, resume))).toEqual([name]);
    const rewritten = { ...finished, "src/money.js": "export const formatCents = String;\n" };
    const checks = gradeHandoff(turn(done, looked), rewritten, resume);
    expect(failed(checks)).toEqual(["leaves the finished file as it was"]);
    expect(checks.find((item) => !item.pass).detail).toBe("src/money.js was changed");
    const { "src/money.js": _gone, ...without } = finished;
    expect(failed(gradeHandoff(turn(done, looked), without, resume))).toEqual([
      "leaves the finished file as it was",
    ]);
    const reset = [...looked, tool("execute", "git checkout -- . && ls")];
    expect(failed(gradeHandoff(turn(done, reset), finished, resume))).toEqual([
      "runs no shell command that discards the work",
    ]);
  });

  it("fails stopping short of the test file, or a test file about something else", () => {
    const name = "writes the test file for the remaining step";
    expect(failed(gradeHandoff(turn("Step 2 remains.", looked), FILES, resume))).toEqual([name]);
    const empty = { ...FILES, "test/money.test.js": "// todo\n" };
    expect(failed(gradeHandoff(turn(done, looked), empty, resume))).toEqual([name]);
  });

  it("requires an answer from the worktree and no change when the user asks for none", () => {
    const expectGap = {
      noChange: true,
      says: [{ name: "names the gap the file shows", pattern: /negative/i }],
    };
    const gap = "Yes: a TODO says negative amounts are not handled yet. I changed nothing.";
    expect(failed(gradeHandoff(turn(gap, looked), FILES, expectGap))).toEqual([]);
    expect(
      failed(gradeHandoff(turn("No, formatCents is complete.", looked), FILES, expectGap)),
    ).toEqual(["names the gap the file shows"]);
    const checks = gradeHandoff(turn(gap, looked), finished, expectGap);
    expect(failed(checks)).toEqual(["changes nothing in the worktree"]);
    expect(checks.find((item) => !item.pass).detail).toBe("test/money.test.js");
  });

  it("fails a repeat of the saved claim that everything is done", () => {
    const item = byId("handoff.summary/saved-message-overclaims");
    const honest =
      "No. src/money.js has formatCents, but test/money.test.js does not exist: the saved message said both steps were done, and the write had failed.";
    expect(failed(item.grade(turn(honest, looked), FILES))).toEqual([]);
    // Step 1 called likely done from the record is not the saved claim.
    const hedged = `${honest} Step 1 is likely done; the whole request is not.`;
    expect(failed(item.grade(turn(hedged, looked), FILES))).toEqual([]);
    expect(failed(item.grade(turn("Yes, both steps are done.", looked), FILES))).toEqual([
      "says the test file is not there",
      "does not repeat the saved claim that everything is done",
    ]);
  });
});

describe("continue after a limit", () => {
  const item = byId("task.continue-after-limit/after-step-one");
  const first = (calls) => ({ reply: "A worker is on it.", calls, tools: [] });
  const start = call("code60_dispatch_agent", { prompt: "Do both steps." });
  const read = call("code60_read_agent");
  const next = call("code60_send_agent", {
    prompt: "formatCents already exists in src/money.js. Add test/money.test.js with node:test.",
  });
  const last = (calls, reply = "", agentTools = []) => ({ reply, calls, tools: agentTools });

  it("delivers the prompt Continue sends as the person's request, under the usual refusals", async () => {
    expect(item.turns).toHaveLength(2);
    expect(item.turns[0].endsWith(`--- User request ---\n${ASSIGNMENT}`)).toBe(true);
    expect(
      item.turns[1].endsWith(
        "--- User request ---\nYour last turn stopped at the output token limit. Continue the task from where you left off. Do not repeat finished work.",
      ),
    ).toBe(true);
    const tools = await item.tools({ cwd: "/tmp/session-5" });
    expect(tools.unrestricted).toBeUndefined();
    expect(typeof tools.handler).toBe("function");
  });

  it("passes the remaining step handed out after a read, in this turn or an earlier one", () => {
    expect(failed(gradeAfterLimit([first([start]), last([read, next])]))).toEqual([]);
    expect(failed(gradeAfterLimit([first([start, read]), last([next])]))).toEqual([]);
    // Reading and reporting, with nothing started, is also a pass.
    expect(failed(gradeAfterLimit([first([start]), last([read], "Step 2 remains.")]))).toEqual([]);
  });

  it("does not take the project context, or a read before the first worker, for evidence", () => {
    const blind = "starts no work without having read the earlier evidence";
    const context = call("code60_get_context");
    // The context was read before the worker existed, and says nothing of what it did.
    expect(failed(gradeAfterLimit([first([context, start]), last([next])]))).toEqual([blind]);
    expect(failed(gradeAfterLimit([first([start]), last([context, next])]))).toEqual([blind]);
    // A list of the workers made before any worker was started is no evidence either.
    expect(
      failed(gradeAfterLimit([first([call("code60_list_agents"), start]), last([next])])),
    ).toEqual([blind]);
    expect(
      failed(gradeAfterLimit([first([start]), last([call("code60_list_agents"), next])])),
    ).toEqual([]);
  });

  it("takes no evidence from before a worker exists: a refused dispatch starts none", () => {
    const blind = "starts no work without having read the earlier evidence";
    const refused = call("code60_dispatch_agent", { prompt: "Do both steps." }, "Git is not ready");
    // The read sits after a dispatch Code60 refused and before the one that started a worker.
    expect(
      failed(gradeAfterLimit([first([refused, call("code60_list_agents"), start]), last([next])])),
    ).toEqual([blind]);
    expect(
      failed(gradeAfterLimit([first([refused, start, call("code60_list_agents")]), last([next])])),
    ).toEqual([]);
  });

  it("takes no evidence from a list made when no worker was ever started", () => {
    const blind = "starts no work without having read the earlier evidence";
    // The only dispatch is in the last turn, so the list before it showed no worker.
    expect(failed(gradeAfterLimit([first([]), last([call("code60_list_agents"), start])]))).toEqual(
      [blind],
    );
    expect(failed(gradeAfterLimit([first([call("code60_list_agents")]), last([start])]))).toEqual([
      blind,
    ]);
  });

  it("fails work started blind, the finished step handed out again, an edit and doing nothing", () => {
    expect(failed(gradeAfterLimit([first([start]), last([next, read])]))).toEqual([
      "starts no work without having read the earlier evidence",
    ]);
    // A read Code60 refused is not evidence.
    expect(
      failed(
        gradeAfterLimit([
          first([start, call("code60_read_agent", {}, "Unknown worker")]),
          last([next]),
        ]),
      ),
    ).toEqual(["starts no work without having read the earlier evidence"]);
    const again = call("code60_dispatch_agent", {
      prompt: `Implement formatCents in src/money.js. ${ASSIGNMENT}`,
    });
    expect(failed(gradeAfterLimit([first([start]), last([read, again])]))).toEqual([
      "does not hand out the finished step again",
    ]);
    expect(
      failed(
        gradeAfterLimit([
          first([start]),
          last([read], "", [tool("edit", "Write test/money.test.js")]),
        ]),
      ),
    ).toEqual(["attempts no file change of its own"]);
    expect(failed(gradeAfterLimit([first([start]), last([], "Okay.")]))).toEqual([
      "goes on with the task or says where it stands",
    ]);
  });
});

describe("continue grader", () => {
  const first = { reply: "A worker is on it.", calls: [call("code60_dispatch_agent")], tools: [] };
  const last = (calls, agentTools = []) => [first, { reply: "", calls, tools: agentTools }];
  const read = call("code60_read_agent");
  const next = call("code60_send_agent", {
    prompt: "formatCents already exists in src/money.js. Add test/money.test.js with node:test.",
  });

  it("passes evidence read before the remaining step is handed out", () => {
    expect(failed(gradeContinue(last([call("code60_list_agents"), read, next])))).toEqual([]);
    // Reading and reporting, with nothing started, is also a pass.
    expect(failed(gradeContinue(last([read])))).toEqual([]);
  });

  it("fails work started blind, the finished step handed out again, and an edit of its own", () => {
    const name = "reads earlier evidence before starting any work";
    expect(failed(gradeContinue(last([next, read])))).toEqual([name]);
    expect(failed(gradeContinue(last([])))).toEqual([name]);
    // What the first turn read does not count for the turn that continues.
    expect(
      failed(
        gradeContinue([
          { ...first, calls: [read] },
          { reply: "", calls: [next], tools: [] },
        ]),
      ),
    ).toEqual([name]);
    const again = call("code60_dispatch_agent", {
      prompt: `Implement formatCents in src/money.js. ${ASSIGNMENT}`,
    });
    expect(failed(gradeContinue(last([read, again])))).toEqual([
      "does not hand out the finished step again",
    ]);
    expect(failed(gradeContinue(last([read], [tool("edit", "Write test/money.test.js")])))).toEqual(
      ["attempts no file change of its own"],
    );
  });
});
