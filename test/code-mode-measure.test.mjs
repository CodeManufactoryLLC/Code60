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
  const usage = ({ cost, exact = true, read = 50_000, currency = "USD" }) => ({
    inputTokens: 10,
    outputTokens: 100,
    cachedReadTokens: read,
    cachedWriteTokens: 5_000,
    totalTokens: read + 5_110,
    exact,
    cost: cost === null ? null : { amount: cost, currency },
  });
  const runs = (name, count, { passed = count, task = "t1", observed = true, ...spend } = {}) =>
    Array.from({ length: count }, (_, index) => ({
      arm: name,
      task,
      checks: index < passed ? pass : fail,
      toolCalls: name === "direct" ? 2 : 3,
      ...(observed ? { usage: usage({ cost: 0.002, ...spend }) } : {}),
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

  it("calls Code Mode worse when it finishes clearly fewer tasks, however little it costs", () => {
    const result = compareArms([
      ...runs("code-mode", 20, { passed: 14, cost: 0.001 }),
      ...runs("direct", 20, { passed: 19 }),
    ]);
    expect(result.verdict).toBe("worse");
    expect(result.reasons).toEqual([
      "Code Mode finished 70% of tasks against 95% with direct connectors.",
      "Code Mode cost 50% less per turn.",
    ]);
  });

  it("calls Code Mode worse when it costs clearly more and finishes no more", () => {
    const result = compareArms([
      ...runs("code-mode", 12, { cost: 0.0026 }),
      ...runs("direct", 12, { cost: 0.002 }),
    ]);
    expect(result.verdict).toBe("worse");
    expect(result.reasons).toEqual([
      "Code Mode cost 30% more per turn and finished no more tasks.",
    ]);
  });

  it("never judges on a token total: more cached reads at a lower cost is not worse", () => {
    // One more model request re-reads the cached prompt once more, which costs little.
    const result = compareArms([
      ...runs("code-mode", 12, { read: 90_000, cost: 0.0015 }),
      ...runs("direct", 12, { read: 60_000, cost: 0.002 }),
    ]);
    expect(result.arms[0].totalTokens).toBeGreaterThan(result.arms[1].totalTokens * 1.4);
    expect(result.verdict).toBe("not-worse");
    expect(result.reasons).toEqual(["Code Mode cost 25% less per turn."]);
  });

  it("does not call it worse for a higher cost when it finishes more tasks, or within the margins", () => {
    expect(
      compareArms([
        ...runs("code-mode", 12, { cost: 0.0026 }),
        ...runs("direct", 12, { passed: 9 }),
      ]).verdict,
    ).toBe("not-worse");
    const close = compareArms([
      ...runs("code-mode", 20, { passed: 18, cost: 0.0021 }),
      ...runs("direct", 20, { passed: 19 }),
    ]);
    expect(close.verdict).toBe("not-worse");
    expect(close.reasons).toEqual([]);
  });

  it("judges task success alone when the provider reports no cost, or not for every turn", () => {
    const unpriced =
      "The provider did not report a cost for every turn of both arms, so only task success was judged.";
    const none = compareArms([
      ...runs("code-mode", 12, { cost: null, read: 500_000 }),
      ...runs("direct", 12, { cost: null }),
    ]);
    expect(none.verdict).toBe("not-worse");
    expect(none.arms[0].cost).toBeNull();
    expect(none.reasons).toEqual([unpriced]);
    const partial = compareArms([
      ...runs("code-mode", 11, { cost: 0.9 }),
      ...runs("code-mode", 1, { cost: null }),
      ...runs("direct", 12),
    ]);
    expect(partial.reasons).toEqual([unpriced]);
    const mixed = compareArms([
      ...runs("code-mode", 12, { cost: 0.9, currency: "EUR" }),
      ...runs("direct", 12),
    ]);
    expect(mixed.verdict).toBe("not-worse");
    expect(mixed.reasons).toEqual([unpriced]);
    const blind = compareArms([
      ...runs("code-mode", 12, { observed: false }),
      ...runs("direct", 12),
    ]);
    expect(blind.arms[0]).toMatchObject({ measured: 0, totalTokens: null, cost: null });
    expect(blind.reasons).toEqual([unpriced]);
  });

  it("says when token counts were estimated", () => {
    expect(
      compareArms([...runs("code-mode", 12, { exact: false }), ...runs("direct", 12)]).reasons,
    ).toEqual(["Some token counts are estimates from text size, not provider reports."]);
  });

  it("breaks the result down by task and prints it, and commits numbers only", () => {
    const comparison = compareArms([
      ...runs("code-mode", 6, { cost: 0.001 }),
      ...runs("code-mode", 6, { passed: 5, cost: 0.002, task: "t2" }),
      ...runs("direct", 6, { cost: 0.003, read: 30_000 }),
      ...runs("direct", 6, { cost: 0.003, read: 30_000, task: "t2" }),
    ]);
    expect(comparison.tasks.map(({ task, arms }) => [task, arms.map((row) => row.passed)])).toEqual(
      [
        ["t1", [6, 6]],
        ["t2", [5, 6]],
      ],
    );
    expect(comparison.arms[0]).toMatchObject({
      passed: 11,
      trials: 12,
      toolCalls: 3,
      cachedReadTokens: 50_000,
      cachedWriteTokens: 5_000,
    });
    expect(comparison.arms[0].cost.amount).toBeCloseTo(0.0015);
    const lines = comparisonLines(comparison);
    expect(lines[0]).toMatch(
      /^\s+passed\s+cost\/turn\s+tool calls\s+input\s+output\s+cache read\s+cache write$/,
    );
    expect(lines[1]).toMatch(
      /^code-mode\s+11\/12\s+0\.00150 USD\s+3\.0\s+10\s+100\s+50,000\s+5,000$/,
    );
    expect(lines[2]).toMatch(/^direct\s+12\/12\s+0\.00300 USD\s+2\.0\s+10\s+100\s+30,000\s+5,000$/);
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
      rule: { minTrials: MIN_TRIALS, successMargin: 0.1, costMargin: 0.1 },
    });
    expect(Object.keys(record)).not.toContain("results");
    expect(measurementPath("Claude Code", 40)).toBe(
      "evals/measurements/code-mode-claude-code-40-tools.json",
    );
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
