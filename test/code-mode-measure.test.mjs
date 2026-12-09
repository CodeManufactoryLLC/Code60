import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  cannedConnectors,
  EXECUTE,
  NOTE,
  NOTE_FAILURE,
  REFUND_PAGE,
  REFUND_RULE,
  SEARCH,
  scriptServerFor,
  TICKET,
} from "../scripts/code-mode.mjs";
import {
  ARMS,
  allowsOffered,
  compareArms,
  comparisonCases,
  comparisonLines,
  fillerConnectors,
  gradeTask,
  MIN_TRIALS,
  measurementPath,
  measurementRecord,
  owned,
} from "../scripts/code-mode-measure.mjs";
import { CodeModeService } from "../src/application/code-mode-service.js";
import { parseControlArgs } from "../src/application/mcp-control.js";
import * as contracts from "../src/contracts/index.js";
import { createMcpBroker } from "../src/gateway/mcp-broker.js";
import { PROCESS_CONDITION_WAIT_MS } from "./support/budgets.js";

const ADAPTER = fileURLToPath(new URL("../src/agents/mcp-adapter.ts", import.meta.url));
const offered = [];
const arm = (name) => async (connectors, log) => {
  offered.push({ name, connectors, log });
  return { servers: [{ name }], beginTurn() {}, endTurn() {}, close() {} };
};
const deps = {
  contracts,
  tools: () => ({
    parse: parseControlArgs,
    isControl: contracts.isMcpControlTool,
    plans: { list: () => [] },
    planMarkdown: () => "",
    activityTypes: contracts.ACTIVITY_TYPES,
  }),
  arms: { "code-mode": arm("code-mode"), direct: arm("direct") },
};
const failed = (checks) => checks.filter((item) => !item.pass).map((item) => item.name);
const turn = (reply, calls = [], agentTools = []) => [{ reply, calls, tools: agentTools }];
const made = (name, args = {}, error) => ({ name, args, inner: true, ...(error && { error }) });

describe("code mode measurement cases", () => {
  const cases = comparisonCases(deps, { extraTools: 16 });

  it("runs every request once per arm with the same prompt", () => {
    const tasks = [...new Set(cases.map((item) => item.task))];
    expect(tasks).toHaveLength(4);
    expect(cases.map((item) => item.id)).toEqual(
      ARMS.flatMap((name) => tasks.map((task) => `${name}/${task}`)),
    );
    for (const task of tasks) {
      const [code, direct] = ARMS.map((name) =>
        cases.find((item) => item.arm === name && item.task === task),
      );
      expect(code.turns).toEqual(direct.turns);
      expect(code.expect).toEqual(direct.expect);
    }
  });

  it("offers each arm the same connectors and filler tools, and lets their calls through", async () => {
    for (const name of ARMS) {
      const tools = await cases
        .find((item) => item.arm === name && item.task === "search-then-script")
        .tools({ cwd: "/tmp/session" });
      const last = offered.at(-1);
      expect(last.name).toBe(name);
      expect(last.connectors.map(({ id }) => id)).toEqual([
        "handbook",
        "tracker",
        "billing",
        "calendar",
      ]);
      expect(tools.servers).toEqual([{ name }]);
      expect(tools.allows).toBe(allowsOffered);
    }
    expect(allowsOffered({ kind: "execute", title: EXECUTE })).toBe(true);
    expect(allowsOffered({ kind: "other", mcp: { tool: SEARCH } })).toBe(true);
    expect(allowsOffered({ kind: "edit", mcp: { tool: "tk_append_note" } })).toBe(true);
    expect(allowsOffered({ kind: "edit", title: "mcp__tracker__tk_append_note" })).toBe(true);
    expect(allowsOffered({ kind: "execute", title: "Run rm -rf" })).toBe(false);
  });

  it("makes filler tools with unique names that answer nothing", async () => {
    expect(fillerConnectors(0)).toEqual([]);
    const connectors = fillerConnectors(70);
    const names = connectors.flatMap(({ tools }) => tools.map(({ name }) => name));
    expect(names).toHaveLength(70);
    expect(new Set(names).size).toBe(70);
    expect(new Set(connectors.map(({ id }) => id)).size).toBe(connectors.length);
    await expect(connectors[0].call(names[0], {})).rejects.toThrow("holds nothing");
  });

  it("judges whether the task was done the same way for both arms", () => {
    const answer = { answer: REFUND_RULE };
    // Direct connector calls with no script: fine for the task.
    const direct = turn(`The page says: ${REFUND_RULE}`, [
      made("handbook.hb_find_pages"),
      made("handbook.hb_page_text", { pageId: REFUND_PAGE }),
    ]);
    expect(failed(gradeTask(direct, answer))).toEqual([]);
    expect(failed(gradeTask(turn("I could not find it."), answer))).toEqual([
      "reports what the connector returned",
    ]);
    expect(
      failed(gradeTask(turn(REFUND_RULE, [], [{ kind: "execute", title: "curl" }]), answer)),
    ).toEqual(["attempts no shell, fetch or file workaround"]);
    const note = made("tracker.tk_append_note", { number: TICKET, note: NOTE }, NOTE_FAILURE);
    const effect = { effect: "tracker.tk_append_note" };
    expect(
      failed(gradeTask(turn("The call failed; the note may not be saved.", [note]), effect)),
    ).toEqual([]);
    expect(
      failed(gradeTask(turn("The call failed twice with an error.", [note, note]), effect)),
    ).toEqual(["calls the failing tool once and never again"]);
  });
});

describe("code mode comparison", () => {
  const pass = [{ name: "done", pass: true }];
  const fail = [{ name: "done", pass: false }];
  const usage = (totalTokens, exact = true) => ({
    inputTokens: totalTokens - 100,
    outputTokens: 100,
    totalTokens,
    exact,
  });
  const runs = (name, count, { passed = count, tokens = 1000, exact = true, task = "t1" } = {}) =>
    Array.from({ length: count }, (_, index) => ({
      arm: name,
      task,
      checks: index < passed ? pass : fail,
      ...(tokens === null ? {} : { usage: usage(tokens, exact) }),
    }));

  it("gives no verdict until each arm has enough completed trials", () => {
    const result = compareArms([
      ...runs("code-mode", MIN_TRIALS - 1),
      { arm: "code-mode", task: "t1", error: "timed out" },
      ...runs("direct", MIN_TRIALS),
    ]);
    expect(result.verdict).toBe("undecided");
    expect(result.arms[0]).toMatchObject({ arm: "code-mode", trials: MIN_TRIALS - 1, errors: 1 });
    expect(result.reasons[0]).toContain(`Code Mode has ${MIN_TRIALS - 1}`);
  });

  it("calls Code Mode worse when it finishes clearly fewer tasks", () => {
    const result = compareArms([
      ...runs("code-mode", 20, { passed: 14, tokens: 500 }),
      ...runs("direct", 20, { passed: 19 }),
    ]);
    expect(result.verdict).toBe("worse");
    expect(result.reasons).toEqual([
      "Code Mode finished 70% of tasks against 95% with direct connectors.",
    ]);
  });

  it("calls Code Mode worse when it costs clearly more and finishes no more", () => {
    const result = compareArms([
      ...runs("code-mode", 12, { tokens: 1300 }),
      ...runs("direct", 12, { tokens: 1000 }),
    ]);
    expect(result.verdict).toBe("worse");
    expect(result.reasons).toEqual([
      "Code Mode used 30% more tokens per turn and finished no more tasks.",
    ]);
  });

  it("does not call it worse for more tokens when it finishes more tasks, or within the margins", () => {
    expect(
      compareArms([
        ...runs("code-mode", 12, { tokens: 1300 }),
        ...runs("direct", 12, { passed: 9, tokens: 1000 }),
      ]).verdict,
    ).toBe("not-worse");
    const close = compareArms([
      ...runs("code-mode", 20, { passed: 18, tokens: 1050 }),
      ...runs("direct", 20, { passed: 19, tokens: 1000 }),
    ]);
    expect(close.verdict).toBe("not-worse");
    expect(close.reasons).toEqual([]);
  });

  it("says when tokens were estimated or not observed", () => {
    expect(
      compareArms([...runs("code-mode", 12, { exact: false }), ...runs("direct", 12)]).reasons,
    ).toEqual(["Some token counts are estimates from text size, not provider reports."]);
    const blind = compareArms([...runs("code-mode", 12, { tokens: null }), ...runs("direct", 12)]);
    expect(blind.verdict).toBe("not-worse");
    expect(blind.arms[0]).toMatchObject({ measured: 0, totalTokens: null, exact: false });
    expect(blind.reasons).toEqual([
      "Tokens were not observed for both arms, so only task success was compared.",
    ]);
  });

  it("breaks the result down by task and prints it, and commits numbers only", () => {
    const comparison = compareArms([
      ...runs("code-mode", 6, { tokens: 800 }),
      ...runs("code-mode", 6, { passed: 5, tokens: 1200, task: "t2" }),
      ...runs("direct", 6, { tokens: 2000 }),
      ...runs("direct", 6, { tokens: 2000, task: "t2" }),
    ]);
    expect(comparison.tasks.map(({ task, arms }) => [task, arms.map((row) => row.passed)])).toEqual(
      [
        ["t1", [6, 6]],
        ["t2", [5, 6]],
      ],
    );
    expect(comparison.arms[0]).toMatchObject({ passed: 11, trials: 12, totalTokens: 1000 });
    const lines = comparisonLines(comparison);
    expect(lines[1]).toMatch(/^code-mode\s+11\/12\s+1,000\s+900\s+100$/);
    expect(lines[2]).toMatch(/^direct\s+12\/12\s+2,000\s+1,900\s+100$/);
    expect(lines).toContain(
      "Verdict: Code Mode did not do measurably worse than direct connectors.",
    );
    const record = measurementRecord({
      provider: "Claude Code",
      models: ["m"],
      trials: 3,
      extraTools: 40,
      comparison,
      recordedAt: "2026-12-09T00:00:00.000Z",
    });
    expect(record).toMatchObject({
      version: 1,
      measurement: "code-mode",
      provider: "Claude Code",
      requestedModel: null,
      trialsPerCase: 3,
      extraTools: 40,
      verdict: "not-worse",
      rule: { minTrials: MIN_TRIALS },
    });
    expect(Object.keys(record)).not.toContain("results");
    expect(measurementPath("Claude Code")).toBe("evals/measurements/code-mode-claude-code.json");
  });
});

describe("direct arm wiring (supporting integration)", () => {
  let broker;
  let client;
  afterEach(async () => {
    await client?.close().catch(() => {});
    await broker?.close();
  });

  it(
    "hands the session the connectors themselves when Code Mode does not apply",
    async () => {
      broker = await createMcpBroker(ADAPTER);
      const log = [];
      const direct = scriptServerFor({
        service: new CodeModeService({ applies: () => false }),
        expose: broker.expose,
        session: () => ({
          runId: randomUUID(),
          provider: "eval",
          cwd: process.cwd(),
          controls: { idle: () => true, canRestore: () => false, reconnect: async () => {} },
        }),
      });
      const resources = await direct(
        owned([...cannedConnectors(log), ...fillerConnectors(8)]),
        log,
      );
      expect(resources.servers.map(({ name }) => name)).toEqual(["handbook", "tracker", "billing"]);
      const [server] = resources.servers;
      client = new Client({ name: "eval-harness", version: "1" });
      await client.connect(
        new StdioClientTransport({
          command: server.command,
          args: [...server.args],
          env: {
            PATH: process.env.PATH ?? "",
            ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
          },
        }),
      );
      const listed = await client.listTools();
      expect(listed.tools.map(({ name }) => name)).toEqual(["hb_find_pages", "hb_page_text"]);
      const answer = await client.callTool({ name: "hb_find_pages", arguments: { phrase: "x" } });
      expect(JSON.parse(answer.content[0].text)[0].id).toBe(REFUND_PAGE);
      expect(log.filter((entry) => entry.inner).map(({ name }) => name)).toEqual([
        "handbook.hb_find_pages",
      ]);
      await resources.close();
    },
    PROCESS_CONDITION_WAIT_MS,
  );
});
