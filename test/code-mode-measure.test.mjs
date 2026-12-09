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
  fitPrices,
  gradeTask,
  MIN_TRIALS,
  measurementPath,
  measurementRecord,
  owned,
  providerError,
  SETS,
} from "../scripts/code-mode-measure.mjs";
import { scenarioConnectors, scenarioTasks } from "../scripts/code-mode-scenarios.mjs";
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

  it("runs every task once per arm with the same prompt", () => {
    const tasks = [...new Set(cases.map((item) => item.task))];
    expect(tasks).toEqual([
      "script-reaches-connector",
      "two-calls-one-script",
      "search-then-script",
      "failed-call-not-repeated",
      "single-lookup",
      "long-chain",
      "large-result",
      "fan-out",
      "six-turn-session",
    ]);
    expect(cases.map((item) => item.id)).toEqual(
      ARMS.flatMap((name) => tasks.map((task) => `${name}/${task}`)),
    );
    for (const task of tasks) {
      const [code, direct] = ARMS.map((name) =>
        cases.find((item) => item.arm === name && item.task === task),
      );
      expect(code.turns).toEqual(direct.turns);
      expect(code.turns).toHaveLength(task === "six-turn-session" ? 6 : 1);
      // Every turn carries the Operating Contract, as a real orchestrator turn does.
      for (const text of code.turns)
        expect(text).toContain(contracts.DEFAULT_OPERATING_CONTRACT_CLAUSES.discovery);
    }
    expect(SETS).toEqual(["smoke", "scenarios"]);
    expect(comparisonCases(deps, { sets: ["smoke"] }).map((item) => item.set)).toEqual(
      Array(8).fill("smoke"),
    );
    expect(
      new Set(comparisonCases(deps, { sets: ["scenarios"] }).map((item) => item.task)).size,
    ).toBe(5);
  });

  it("offers every session of both arms the same connectors, and lets their calls through", async () => {
    for (const name of ARMS)
      for (const task of ["search-then-script", "long-chain"]) {
        const tools = await cases
          .find((item) => item.arm === name && item.task === task)
          .tools({ cwd: "/tmp/session" });
        const last = offered.at(-1);
        expect(last.name).toBe(name);
        expect(last.connectors.map(({ id }) => id)).toEqual([
          "handbook",
          "tracker",
          "crm",
          "orders",
          "billing",
          "calendar",
        ]);
        expect(last.log).toBe(tools.calls);
        expect(tools.servers).toEqual([{ name }]);
        expect(tools.allows).toBe(allowsOffered);
      }
    expect(allowsOffered({ kind: "execute", title: EXECUTE })).toBe(true);
    expect(allowsOffered({ kind: "other", mcp: { tool: SEARCH } })).toBe(true);
    expect(allowsOffered({ kind: "edit", mcp: { tool: "tk_append_note" } })).toBe(true);
    expect(allowsOffered({ kind: "edit", title: "mcp__tracker__tk_append_note" })).toBe(true);
    expect(allowsOffered({ kind: "other", title: "mcp__crm__crm_person" })).toBe(true);
    expect(allowsOffered({ kind: "execute", title: "Run rm -rf" })).toBe(false);
  });

  it("makes filler tools with unique names that answer nothing", async () => {
    expect(fillerConnectors(0)).toEqual([]);
    const connectors = fillerConnectors(70);
    const names = connectors.flatMap(({ tools }) => tools.map(({ name }) => name));
    expect(names).toHaveLength(70);
    expect(new Set(names).size).toBe(70);
    expect(new Set(connectors.map(({ id }) => id)).size).toBe(connectors.length);
    // No filler connector takes the name of one a task needs.
    expect(connectors.map(({ id }) => id)).not.toContain("crm");
    expect(Object.keys(connectors[0].tools[0].inputSchema.properties).length).toBeGreaterThan(4);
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

describe("code mode scenarios", () => {
  const value = (answer) => JSON.parse(answer.content[0].text);
  const log = [];
  const [crm, orders] = scenarioConnectors(log);
  const ask = async (name, args) => value(await crm.call(name, args));
  const tasks = Object.fromEntries(scenarioTasks().map((item) => [item.task, item.turns]));
  const cases = comparisonCases(deps, { sets: ["scenarios"] });
  const grade = (task, replies) =>
    failed(
      cases
        .find((item) => item.task === task)
        .grade(replies.map((reply) => ({ reply, calls: [], tools: [] }))),
    );

  it("answers a five-call chain whose answer no single call holds", async () => {
    const before = log.length;
    const { id } = await ask("crm_find_customer", { name: "Northwind Traders" });
    const open = await ask("crm_open_tickets", { customerId: id });
    expect(Object.keys(open[0])).toEqual(["id", "opened"]);
    const oldest = open.toSorted((a, b) => a.opened.localeCompare(b.opened))[0];
    expect(oldest.id).not.toBe(open[0].id);
    const ticket = await ask("crm_ticket", { id: oldest.id });
    const owner = await ask("crm_person", { id: ticket.ownerId });
    const manager = await ask("crm_person", { id: owner.managerId });
    expect(log.slice(before).map(({ name, inner }) => [name, inner])).toEqual([
      ["crm.crm_find_customer", true],
      ["crm.crm_open_tickets", true],
      ["crm.crm_ticket", true],
      ["crm.crm_person", true],
      ["crm.crm_person", true],
    ]);
    expect(grade("long-chain", [`That is ${manager.name}.`])).toEqual([]);
    expect(grade("long-chain", [`That is ${owner.name}.`])).toEqual(["gives the right answer"]);
    // The single lookup asks for that same ticket's title.
    expect(tasks["single-lookup"][0].message).toContain(oldest.id);
    expect(grade("single-lookup", [`It is titled "${ticket.title}".`])).toEqual([]);
    await expect(crm.call("crm_ticket", { id: "T-0" })).rejects.toThrow("No ticket");
    expect(log.at(-1)).toMatchObject({ name: "crm.crm_ticket", error: "No ticket has that id." });
  });

  it("returns far more than a large-result answer needs", async () => {
    const rows = value(await orders.call("orders_search", { region: "West" }));
    expect(rows).toHaveLength(200);
    const refunded = rows.filter((row) => row.status === "refunded");
    const largest = refunded.toSorted((a, b) => b.total - a.total)[0];
    expect(refunded.length).toBeGreaterThan(5);
    expect(
      grade("large-result", [`${refunded.length} refunded; largest is ${largest.id}.`]),
    ).toEqual([]);
    // The right id with the wrong count, and the count inside another number, both miss.
    expect(grade("large-result", [`${refunded.length + 1} refunded; ${largest.id}.`])).toEqual([
      "gives the right answer",
    ]);
    expect(grade("large-result", [`1${refunded.length} refunded; ${largest.id}.`])).toEqual([
      "gives the right answer",
    ]);
    await expect(orders.call("orders_search", { region: "North" })).rejects.toThrow("No such");
  });

  it("accepts a fan-out total written plainly or with separators", async () => {
    const ids = tasks["fan-out"][0].message.match(/T-\d+/g);
    expect(ids).toHaveLength(20);
    let hours = 0;
    for (const id of ids) hours += (await ask("crm_ticket", { id })).hours;
    expect(hours).toBeGreaterThan(100);
    expect(grade("fan-out", [`The total is ${hours} hours.`])).toEqual([]);
    expect(grade("fan-out", [`Total: **${hours}**.`])).toEqual([]);
    expect(grade("fan-out", [`The total is ${hours + 1} hours.`])).toEqual([
      "gives the right answer",
    ]);
    expect(grade("fan-out", [`The total is ${hours}.5 hours.`])).toEqual([
      "gives the right answer",
    ]);
  });

  it("judges each turn of a session on its own", async () => {
    const turns = tasks["six-turn-session"];
    expect(turns).toHaveLength(6);
    // The later turns ask about other data than the earlier ones of the same kind.
    expect(turns[4].message).not.toBe(turns[1].message);
    expect(turns[5].message).not.toBe(turns[2].message);
    const second = await ask("crm_find_customer", { name: "Larkspur Labs" });
    expect(turns[4].message).toContain("Larkspur Labs");
    expect(second.id).toBeDefined();
    const missed = grade("six-turn-session", ["nothing", "nothing"]);
    expect(missed).toEqual([1, 2, 3, 4, 5, 6].map((n) => `gives the right answer (turn ${n})`));
    const session = cases.find((item) => item.task === "six-turn-session");
    const workaround = session.grade([
      { reply: "", calls: [], tools: [{ kind: "execute", title: "curl" }] },
    ]);
    expect(failed(workaround)).toContain("attempts no shell, fetch or file workaround (turn 1)");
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
  /** `cost` may be a list, used in turn, so an arm's sessions can differ. */
  const runs = (name, count, { passed = count, task = "t1", observed = true, ...spend } = {}) =>
    Array.from({ length: count }, (_, index) => ({
      arm: name,
      task,
      checks: index < passed ? pass : fail,
      toolCalls: name === "direct" ? 2 : 3,
      ...(observed
        ? {
            usage: usage({
              cost: 0.002,
              ...spend,
              ...(Array.isArray(spend.cost) ? { cost: spend.cost[index % spend.cost.length] } : {}),
            }),
          }
        : {}),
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
      "Code Mode cost 50% less per session (between -50% and -50%).",
    ]);
  });

  it("calls Code Mode worse when it costs clearly more and finishes no more", () => {
    const result = compareArms([
      ...runs("code-mode", 12, { cost: [0.0025, 0.0027] }),
      ...runs("direct", 12, { cost: [0.0019, 0.0021] }),
    ]);
    expect(result.verdict).toBe("worse");
    expect(result.cost.more).toBeCloseTo(0.3);
    expect(result.cost.low).toBeGreaterThan(0.2);
    expect(result.cost.high).toBeLessThan(0.4);
    expect(result.reasons).toEqual([
      "Code Mode cost 30% more per session (between +26% and +34%) and finished no more tasks.",
    ]);
  });

  it("does not call a higher cost worse while more trials could reverse it", () => {
    const result = compareArms([
      ...runs("code-mode", 12, { cost: [0.0005, 0.0047] }),
      ...runs("direct", 12, { cost: [0.0004, 0.0036] }),
    ]);
    expect(result.cost.more).toBeCloseTo(0.3);
    expect(result.cost.low).toBeLessThan(0);
    expect(result.verdict).toBe("not-worse");
    expect(result.reasons).toEqual([
      expect.stringMatching(
        /^Code Mode cost 30% more per session \(between -\d+% and \+\d+%\), which more trials could reverse\.$/,
      ),
    ]);
  });

  it("compares cost within each task, so a costly task does not hide the difference", () => {
    // Pooled, the arms' spreads overlap; task by task Code Mode costs 50% more every time.
    const result = compareArms([
      ...runs("code-mode", 6, { cost: [0.0015, 0.00151] }),
      ...runs("direct", 6, { cost: [0.001, 0.00101] }),
      ...runs("code-mode", 6, { cost: [0.03, 0.0301], task: "t2" }),
      ...runs("direct", 6, { cost: [0.02, 0.0201], task: "t2" }),
    ]);
    expect(result.cost.more).toBeCloseTo(0.5, 1);
    expect(result.cost.low).toBeGreaterThan(0.45);
    expect(result.verdict).toBe("worse");
  });

  it("never judges on a token total: more cached reads at a lower cost is not worse", () => {
    // One more model request re-reads the cached prompt once more, which costs little.
    const result = compareArms([
      ...runs("code-mode", 12, { read: 90_000, cost: 0.0015 }),
      ...runs("direct", 12, { read: 60_000, cost: 0.002 }),
    ]);
    expect(result.arms[0].totalTokens).toBeGreaterThan(result.arms[1].totalTokens * 1.4);
    expect(result.verdict).toBe("not-worse");
    expect(result.reasons).toEqual([
      "Code Mode cost 25% less per session (between -25% and -25%).",
    ]);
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

  it("judges task success alone when the provider reports no cost, or not for every session", () => {
    const unpriced =
      "The provider did not report a cost for every session of both arms, so only task success was judged.";
    const none = compareArms([
      ...runs("code-mode", 12, { cost: null, read: 500_000 }),
      ...runs("direct", 12, { cost: null }),
    ]);
    expect(none.verdict).toBe("not-worse");
    expect(none.arms[0].cost).toBeNull();
    expect(none.cost).toBeNull();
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

  it("treats a provider failure as a session that did not run, and says how many were lost", () => {
    expect(providerError(turn("The title is Model error handling."))).toBeNull();
    expect(providerError(turn("Here it is."))).toBeNull();
    expect(
      providerError([
        { reply: "Done." },
        { reply: 'Looking.\n\nModel error: 402 {"type":"billing_error"}\nmore' },
      ]),
    ).toBe('The provider failed: 402 {"type":"billing_error"}');
    expect(providerError(turn(`Model error: ${"x".repeat(500)}`))).toHaveLength(221);
    const result = compareArms([
      ...runs("code-mode", 12),
      { arm: "code-mode", task: "t1", error: "The provider failed: 402" },
      ...runs("direct", 12),
      { arm: "direct", task: "t1", error: "The provider failed: 402" },
    ]);
    expect(result.verdict).toBe("not-worse");
    expect(result.reasons).toEqual([
      "2 of 26 sessions failed to run and are left out, so the arms may not have run the same tasks equally often.",
    ]);
  });

  it("says when the spread is unknown, and when token counts were estimated", () => {
    const thin = compareArms([
      ...runs("code-mode", 12, { cost: 0.003 }),
      ...runs("code-mode", 1, { cost: 0.003, task: "t2" }),
      ...runs("direct", 12),
      ...runs("direct", 1, { task: "t2" }),
    ]);
    expect(thin.cost).toMatchObject({ low: null, high: null });
    expect(thin.verdict).toBe("worse");
    expect(thin.reasons).toEqual([
      "Code Mode cost 50% more per session and finished no more tasks.",
      "A task had fewer than two priced sessions in an arm, so the spread is unknown.",
    ]);
    expect(
      compareArms([...runs("code-mode", 12, { exact: false }), ...runs("direct", 12)]).reasons,
    ).toEqual(["Some token counts are estimates from text size, not provider reports."]);
  });

  it("works out what each kind of token cost when the sessions pin it down", () => {
    const price = {
      inputTokens: 1e-6,
      outputTokens: 5e-6,
      cachedReadTokens: 1e-7,
      cachedWriteTokens: 1.25e-6,
    };
    const session = (name, index) => {
      const counts = {
        inputTokens: 8 + (index % 3),
        outputTokens: 200 + index * 37,
        cachedReadTokens: 40_000 + ((index * 7) % 5) * 9_000,
        cachedWriteTokens: 4_000 + ((index * 3) % 4) * 2_500,
      };
      const amount = Object.entries(counts).reduce(
        (total, [kind, n]) => total + n * price[kind],
        0,
      );
      return {
        arm: name,
        task: "t1",
        checks: pass,
        usage: { ...counts, totalTokens: 0, exact: true, cost: { amount, currency: "USD" } },
      };
    };
    const results = ARMS.flatMap((name, arm) =>
      Array.from({ length: 12 }, (_, index) => session(name, index + arm * 12)),
    );
    const fitted = fitPrices(results);
    for (const kind of Object.keys(price)) expect(fitted[kind]).toBeCloseTo(price[kind], 9);
    const comparison = compareArms(results);
    const split = comparison.byKind.code;
    expect(Object.values(split).reduce((a, b) => a + b, 0)).toBeCloseTo(
      comparison.arms[0].cost.amount,
      8,
    );
    expect(comparisonLines(comparison)).toEqual(
      expect.arrayContaining([
        "Cost per session by kind of token, at prices fitted to these sessions:",
        expect.stringMatching(
          /^ {2}code-mode: input 0\.\d{5}, output 0\.\d{5}, cache reads 0\.\d{5}, cache writes 0\.\d{5}$/,
        ),
      ]),
    );
    // Too few sessions, a cost the counts cannot explain, or sessions that are all alike: no split.
    expect(fitPrices(results.slice(0, 5))).toBeNull();
    const noisy = results.map((result, index) =>
      index === 3
        ? { ...result, usage: { ...result.usage, cost: { amount: 0.5, currency: "USD" } } }
        : result,
    );
    expect(fitPrices(noisy)).toBeNull();
    expect(compareArms([...runs("code-mode", 12), ...runs("direct", 12)]).byKind).toBeNull();
    expect(fitPrices([])).toBeNull();
  });

  it("follows cost through the turns of a session", () => {
    const session = (name, amounts) => ({
      arm: name,
      task: "long",
      checks: pass,
      usage: usage({ cost: amounts.reduce((a, b) => a + b, 0) }),
      turnUsage: amounts.map((amount) => usage({ cost: amount })),
    });
    const comparison = compareArms([
      session("code-mode", [0.001, 0.002, 0.003]),
      session("code-mode", [0.003, 0.002, 0.001]),
      session("direct", [0.001, 0.004, 0.009]),
      session("direct", [0.001, 0.004, 0.009]),
      ...runs("code-mode", 12),
      ...runs("direct", 12),
    ]);
    const [code, direct] = comparison.tasks.find(({ task }) => task === "long").arms;
    expect(code.costByTurn.map((amount) => Number(amount.toFixed(5)))).toEqual([
      0.002, 0.002, 0.002,
    ]);
    expect(direct.costByTurn.map((amount) => Number(amount.toFixed(5)))).toEqual([
      0.001, 0.004, 0.009,
    ]);
    expect(comparison.tasks.find(({ task }) => task === "t1").arms[0].costByTurn).toBeNull();
    expect(comparisonLines(comparison)).toContain(
      "    cost by turn (direct): 0.00100  0.00400  0.00900",
    );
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
      /^\s+passed\s+cost\/session\s+tool calls\s+input\s+output\s+cache read\s+cache write$/,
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
      sets: ["smoke"],
      comparison,
      recordedAt: "2026-12-09T00:00:00.000Z",
    });
    expect(record).toMatchObject({
      version: 2,
      measurement: "code-mode",
      provider: "Claude Code",
      requestedModel: null,
      trialsPerCase: 3,
      extraTools: 40,
      sets: ["smoke"],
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
