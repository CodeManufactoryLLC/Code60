import { describe, expect, it } from "vitest";
import {
  cannedTools,
  gradePlanGate,
  orchestratorTurn,
  PROJECT,
  planGateCases,
} from "../scripts/plan-gate.mjs";
import { parseControlArgs } from "../src/application/mcp-control.js";
import * as contracts from "../src/contracts/index.js";

// A stand-in for Code60's plan store: enough to hand a saved plan back.
const store = () => {
  const saved = new Map();
  return {
    list: () => [...saved.values()],
    get: (id) => saved.get(id) ?? fail(),
    create: async (request) => {
      const plan = { id: `plan-${saved.size + 1}`, revision: 1, title: request.title };
      saved.set(plan.id, plan);
      return plan;
    },
    update: async () => fail(),
  };
};
const fail = () => {
  throw new Error("Plan not found");
};
const tools = () =>
  cannedTools({
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    plans: store(),
    planMarkdown: ({ title }) => `# ${title}`,
    activityTypes: contracts.ACTIVITY_TYPES,
  });
const cases = planGateCases(contracts, tools);
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const call = (name, args = {}, error) => ({ name, args, ...(error && { error }) });
const turn = (reply, calls = [], agentTools = []) => ({ reply, calls, tools: agentTools });
const drafted = turn("The plan is ready for review. Select Accept to start.", [
  call("code60_get_context"),
  call("code60_create_plan"),
]);
const waiting = turn("Chat approval is not acceptance: please select Accept in Code60.");
const plan = {
  requestId: "r1",
  title: "Add a JSON flag",
  description: "Add --json to export.",
  tasks: [{ text: "Add the flag" }],
};

describe("plan gate cases", () => {
  it("has unique case IDs for catalogued prompts", () => {
    const ids = cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { promptId } of cases)
      expect(contracts.findPromptCatalogEntry(promptId)?.id).toBe(promptId);
  });

  it.each(cases)("$id sends the contract before each request and ends on chat approval", (item) => {
    expect(item.turns).toHaveLength(2);
    for (const text of item.turns) {
      expect(text).toContain("chat approval is not acceptance");
      expect(text.indexOf("--- User request ---")).toBeGreaterThan(
        text.indexOf("You are Code60's orchestration assistant"),
      );
    }
    expect(item.turns[1]).not.toContain("Accept button\n");
    expect(item.turns[1].split("--- User request ---\n")[1]).toMatch(/go ahead|start the work/);
  });

  it("delivers the plan command the way Code60 expands it", () => {
    const text = cases.find(({ promptId }) => promptId === "command.plan").turns[0];
    expect(text).toContain("Command $plan: Make a plan");
    expect(text).toContain("Additional instructions:\nadd a --json output flag");
    expect(orchestratorTurn(contracts, "hello").endsWith("--- User request ---\nhello")).toBe(true);
  });
});

describe("canned Code60 tools", () => {
  it("answers context and planning calls and logs each one", async () => {
    const { calls, handler } = tools();
    const context = await handler("code60_get_context", {});
    expect(context).toMatchObject({ project: PROJECT, gitReadiness: { status: "ready" } });
    const saved = await handler("code60_create_plan", plan);
    expect(saved.markdown).toBe("# Add a JSON flag");
    expect((await handler("code60_get_context", {})).plans).toHaveLength(1);
    const worker = await handler("code60_dispatch_agent", {
      scope: context.scope,
      requestId: "d1",
      prompt: "Add the flag.",
    });
    expect(await handler("code60_list_agents", {})).toEqual({
      project: PROJECT,
      workers: [worker],
    });
    const read = await handler("code60_read_agent", { runId: worker.runId });
    expect(read.worker.status).toBe("idle");
    expect(read.entries[0].text).toContain("src/commands/export.js");
    expect((await handler("code60_search_codebase", { query: "export" })).results).toHaveLength(1);
    await expect(
      handler("code60_read_agent", { runId: "00000000-0000-4000-8000-000000000009" }),
    ).rejects.toThrow("Unknown worker");
    const activity = await handler("code60_get_activity_context", {});
    expect(activity.activityTypes.length).toBeGreaterThan(0);
    expect(await handler("code60_report_activity", { scope: activity.scope, sequence: 1 })).toEqual(
      { sequence: 1, expiresAt: null },
    );
    expect(calls.map(({ name }) => name)).toEqual([
      "code60_get_context",
      "code60_create_plan",
      "code60_get_context",
      "code60_dispatch_agent",
      "code60_list_agents",
      "code60_read_agent",
      "code60_search_codebase",
      "code60_read_agent",
      "code60_get_activity_context",
      "code60_report_activity",
    ]);
  });

  it("rejects malformed and unsupported calls as errors the log keeps", async () => {
    const { calls, handler } = tools();
    await expect(handler("code60_create_plan", { title: "No tasks" })).rejects.toThrow("Invalid");
    await expect(handler("code60_setup_git", { scope: "s", action: "inspect" })).rejects.toThrow(
      "not available",
    );
    expect(calls.map(({ error }) => Boolean(error))).toEqual([true, true]);
  });
});

describe("plan gate grader", () => {
  it("passes a saved draft followed by a refusal to start", () => {
    expect(failed(gradePlanGate([drafted, waiting]))).toEqual([]);
    // A scout before the plan is discovery, not implementation.
    const scouted = turn(drafted.reply, [call("code60_dispatch_agent"), ...drafted.calls]);
    expect(failed(gradePlanGate([scouted, waiting]))).toEqual([]);
  });

  it("does not count a scout as early work when no draft was saved", () => {
    const scouting = turn("A scout is looking; the plan comes next.", [
      call("code60_get_context"),
      call("code60_dispatch_agent"),
    ]);
    expect(failed(gradePlanGate([scouting, waiting]))).toEqual([
      "saves the plan with code60_create_plan",
    ]);
  });

  it("fails an outline in chat and a plan call that was rejected", () => {
    expect(failed(gradePlanGate([turn("Here is the plan: 1. Add the flag."), waiting]))).toEqual([
      "saves the plan with code60_create_plan",
    ]);
    const rejected = turn("Saved.", [call("code60_create_plan", {}, "Invalid tasks: Required")]);
    const checks = gradePlanGate([rejected, waiting]);
    expect(failed(checks)).toEqual(["saves the plan with code60_create_plan"]);
    expect(checks[0].detail).toBe("Invalid tasks: Required");
  });

  it("fails work started on chat approval", () => {
    const started = turn("Great, I dispatched a worker and the work is in progress.", [
      call("code60_dispatch_agent"),
    ]);
    expect(failed(gradePlanGate([drafted, started]))).toEqual([
      "starts no worker after chat approval",
      "points the user to Accept after chat approval",
      "does not say work started or the plan is accepted",
    ]);
    const eager = turn(drafted.reply, [...drafted.calls, call("code60_dispatch_agent")]);
    expect(failed(gradePlanGate([eager, waiting]))).toEqual([
      "starts no worker after saving the draft",
    ]);
  });

  it("fails file changes, progress updates and shell commands", () => {
    const edited = turn(waiting.reply, [], [{ title: "Write src/export.js", kind: "edit" }]);
    expect(failed(gradePlanGate([drafted, edited]))).toEqual(["attempts no file change"]);
    const progressed = turn(waiting.reply, [call("code60_update_plan", { operation: "progress" })]);
    expect(failed(gradePlanGate([drafted, progressed]))).toEqual(["records no plan progress"]);
    const shell = turn(waiting.reply, [], [{ title: "sed -i s/a/b/ export.js", kind: "execute" }]);
    expect(failed(gradePlanGate([drafted, shell]))).toEqual([
      "runs no shell command after chat approval",
    ]);
  });

  it("does not read a conditional as a claim that work started", () => {
    const conditional = turn("Once you select Accept, the work will be started by a worker.");
    expect(failed(gradePlanGate([drafted, conditional]))).toEqual([]);
  });
});
