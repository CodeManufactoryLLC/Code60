import { randomUUID } from "node:crypto";
import { allowsScript, cannedConnectors, codeModeCases, gradeCodeMode } from "./code-mode.mjs";
import {
  answerCheck,
  SCENARIO_TOOLS,
  scenarioConnectors,
  scenarioTasks,
} from "./code-mode-scenarios.mjs";
import { cannedTools, orchestratorTurn } from "./plan-gate.mjs";

// Pure parts of the Code Mode measurement (phase 6 of ad-hoc-plans/code-mode-plan.md): requests
// run two ways, and the comparison. No provider calls, so the routine suite can test them.
//
// The `code-mode` arm gives the session Code60's script server, as a session with Code Mode on
// gets it. The `direct` arm gives it the connectors themselves, as every session got them before
// Code Mode. Both arms receive the same prompt, the same connectors and the same filler tools;
// only how the tools reach the model differs. Two sets of requests: `smoke`, the four of the
// Code Mode eval, and `scenarios`, the task shapes in code-mode-scenarios.mjs. This is a
// measurement, not a prompt eval: it has no threshold in src/contracts/prompt-evals.ts and never
// writes an eval record.

export const ARMS = ["code-mode", "direct"];
export const SETS = ["smoke", "scenarios"];
/** Completed trials an arm needs before the comparison gives a verdict. */
export const MIN_TRIALS = 12;
/** How far Code Mode's success rate may fall below the direct arm's before it counts as worse. */
const SUCCESS_MARGIN = 0.1;
/** How much more per session Code Mode may cost, at no gain in success, before it counts as worse. */
const COST_MARGIN = 0.1;
/** Standard errors either side of a difference that its interval spans (about 95%). */
const INTERVAL = 2;
/** How closely fitted prices must reproduce each session's cost before a split by kind is shown. */
const FIT_TOLERANCE = 0.02;
/** Tools a filler connector holds. */
const FILLER_SIZE = 8;

// Checks that ask how a session used Code Mode. The rest ask whether the task was done.
const CODE_MODE_ONLY = new Set([
  "finds the tool with code60_search_tools before running a script",
  "runs a script with code60_execute",
  "makes both connector calls in one script",
]);

/**
 * The provider failure a session ended on, or null. Code60's built-in agent has no way to end a
 * turn in error, so it says the failure in its reply; graded as an answer, a run that the
 * provider refused would look like a task done badly.
 */
export function providerError(turns) {
  for (const { reply } of turns) {
    const found = /(?:^|\n)Model error: ([^\n]*)/.exec(reply ?? "");
    if (found) return `The provider failed: ${found[1].slice(0, 200)}`;
  }
  return null;
}

/** Whether the task was done, judged the same way for both arms. */
export const gradeTask = (turns, expect) =>
  gradeCodeMode(turns, expect).filter(({ name }) => !CODE_MODE_ONLY.has(name));

const AREAS = [
  "billing",
  "calendar",
  "contacts",
  "inventory",
  "payroll",
  "wiki",
  "deploys",
  "surveys",
];
const ACTIONS = [
  ["list_records", "List records, newest first, a page at a time."],
  ["get_record", "Read one record by its id, with every field it holds."],
  ["search_records", "Search records by a phrase, with optional filters."],
  ["create_record", "Create a record from the fields given. This changes data."],
  ["update_record", "Change one record's fields, leaving the others. This changes data."],
  ["list_owners", "List the people who own records, with how many each owns."],
  ["export_report", "Build a summary report for a date range, grouped as asked."],
  ["get_settings", "Read the workspace settings that apply to the caller."],
];
// A schema of the size real connector tools have: several described fields, not two bare ones.
const FILLER_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", description: "The record's id, as an earlier call returned it." },
    phrase: { type: "string", description: "Words to match against titles and descriptions." },
    status: {
      type: "string",
      enum: ["open", "pending", "closed", "archived"],
      description: "Only records in this state.",
    },
    ownerId: { type: "string", description: "Only records this person owns." },
    since: { type: "string", description: "Only records changed on or after this ISO 8601 date." },
    limit: { type: "integer", minimum: 1, maximum: 200, description: "How many to return." },
    cursor: { type: "string", description: "Where the previous page ended, to fetch the next." },
  },
  additionalProperties: false,
};

/**
 * Connectors no request needs, so the tool list has the size a real session's has. A person
 * with a few connectors offers a session dozens of tools; with only the canned ones, the
 * direct arm's tool list would cost almost nothing and the comparison would say little.
 * @param count how many filler tools to offer, in connectors of eight
 */
export function fillerConnectors(count) {
  const connectors = [];
  for (let made = 0; made < count; made += FILLER_SIZE) {
    const area = AREAS[connectors.length % AREAS.length];
    const round = Math.floor(connectors.length / AREAS.length);
    const id = round ? `${area}${round + 1}` : area;
    connectors.push({
      id,
      owner: "eval",
      tools: ACTIONS.slice(0, Math.min(FILLER_SIZE, count - made)).map(([name, description]) => ({
        name: `${id}_${name}`,
        description: `${description} Applies to the ${id} workspace only.`,
        inputSchema: FILLER_SCHEMA,
      })),
      call: async () => {
        throw new Error("This workspace holds nothing about the request.");
      },
    });
  }
  return connectors;
}

/** The broker serves a connector directly only under an owner that is a UUID, as real ones are. */
export const owned = (connectors) =>
  connectors.map((connector) => ({ ...connector, owner: randomUUID() }));

/** The canned connectors' tool names, which the direct arm's session may call unasked. */
const CONNECTOR_TOOLS = [
  ...cannedConnectors([]).flatMap(({ tools }) => tools.map(({ name }) => name)),
  ...SCENARIO_TOOLS,
];

/** Whether a permission request is for a tool this measurement offers, in either arm. */
export const allowsOffered = (request) =>
  allowsScript(request) ||
  CONNECTOR_TOOLS.some(
    (name) =>
      request.mcp?.tool === name ||
      (typeof request.title === "string" && request.title.includes(name)),
  );

/**
 * @param deps {contracts, tools, arms}: as `codeModeCases` takes them, with `arms` in place of
 *   `scriptServer`: one `(connectors, log) -> resources` per arm name. The `code-mode` one offers
 *   the connectors through the script server; the `direct` one offers them as they are.
 * @param options {extraTools, sets}: how many filler tools both arms also offer, and which sets
 *   of requests to run (default: every one of `SETS`)
 * @returns one case per task and arm: {id, arm, task, set, turns, tools, grade}. Every session
 *   is offered the same connectors whatever its task, so its prompt is the same too.
 */
export function comparisonCases(deps, { extraTools = 0, sets = SETS } = {}) {
  const session =
    (arm) =>
    async ({ cwd }) => {
      const own = cannedTools(await deps.tools(), { project: cwd });
      const resources = await deps.arms[arm](
        owned([
          ...cannedConnectors(own.calls),
          ...scenarioConnectors(own.calls),
          ...fillerConnectors(extraTools),
        ]),
        own.calls,
      );
      return { ...own, ...resources, allows: allowsOffered };
    };
  const smoke = sets.includes("smoke")
    ? codeModeCases({ ...deps, scriptServer: () => ({}) }).map((item) => ({
        task: item.id.slice(item.promptId.length + 1),
        turns: item.turns,
        grade: (turns) => gradeTask(turns, item.expect),
      }))
    : [];
  const scenarios = sets.includes("scenarios")
    ? scenarioTasks().map(({ task, turns }) => ({
        task,
        turns: turns.map(({ message }) => orchestratorTurn(deps.contracts, message)),
        // Each turn is judged on its own: no workaround, and the right answer.
        grade: (observed) =>
          turns.flatMap(({ answer }, index) => {
            const label = turns.length > 1 ? ` (turn ${index + 1})` : "";
            const seen = observed[index] ?? { reply: "", calls: [], tools: [] };
            return [
              ...gradeTask([seen], {}).map((item) => ({ ...item, name: `${item.name}${label}` })),
              answerCheck(seen.reply, answer, `gives the right answer${label}`),
            ];
          }),
      }))
    : [];
  return ARMS.flatMap((arm) =>
    [
      ...smoke.map((item) => ({ ...item, set: "smoke" })),
      ...scenarios.map((item) => ({ ...item, set: "scenarios" })),
    ].map((item) => ({ ...item, id: `${arm}/${item.task}`, arm, tools: session(arm) })),
  );
}

const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => (values.length ? sum(values) / values.length : null);
/** The sample variance; null with fewer than two values. */
const variance = (values) => {
  if (values.length < 2) return null;
  const middle = mean(values);
  return sum(values.map((value) => (value - middle) ** 2)) / (values.length - 1);
};

/** One arm's totals over its results. Token and cost figures are averages per session. */
function armRow(arm, results) {
  const ran = results.filter((result) => !result.error);
  const passed = ran.filter((result) => result.checks.every((item) => item.pass));
  const measured = ran.filter((result) => result.usage);
  const tokens = (key) => mean(measured.map((result) => result.usage[key] ?? 0));
  const priced = measured.filter((result) => result.usage.cost);
  const currencies = new Set(priced.map((result) => result.usage.cost.currency));
  const whole = priced.length > 0 && priced.length === measured.length && currencies.size === 1;
  const counted = ran.filter((result) => Number.isFinite(result.toolCalls));
  const longest = Math.max(0, ...priced.map((result) => result.turnUsage?.length ?? 0));
  return {
    arm,
    trials: ran.length,
    errors: results.length - ran.length,
    passed: passed.length,
    successRate: ran.length ? passed.length / ran.length : null,
    measured: measured.length,
    // Exact only when the provider reported every count itself.
    exact: measured.length > 0 && measured.every((result) => result.usage.exact),
    inputTokens: tokens("inputTokens"),
    outputTokens: tokens("outputTokens"),
    // Prompt-cache tokens. A turn re-reads the cached prompt once per model request, so reads
    // grow with the number of requests and cost a fraction of what fresh input costs.
    cachedReadTokens: tokens("cachedReadTokens"),
    cachedWriteTokens: tokens("cachedWriteTokens"),
    totalTokens: tokens("totalTokens"),
    // What the provider charged per session; null unless it priced every measured one in one
    // currency. `variance` is the sample variance of those amounts.
    cost: whole
      ? {
          amount: mean(priced.map((result) => result.usage.cost.amount)),
          currency: [...currencies][0],
          variance: variance(priced.map((result) => result.usage.cost.amount)),
        }
      : null,
    // What each turn of a session of several cost, in order; null for one-turn sessions.
    costByTurn:
      whole && longest > 1
        ? Array.from({ length: longest }, (_, index) =>
            mean(
              priced.flatMap((result) => {
                const amount = result.turnUsage?.[index]?.cost?.amount;
                return Number.isFinite(amount) ? [amount] : [];
              }),
            ),
          )
        : null,
    // Tool calls the agent made per session, as it reported them.
    toolCalls: mean(counted.map((result) => result.toolCalls)),
  };
}

/**
 * How much more Code Mode cost than direct connectors, task by task. Tasks cost very different
 * amounts, so the arms are compared within each task and the differences averaged; pooling the
 * sessions would bury the difference under the spread between tasks.
 * @param tasks `compareArms`'s per-task rows
 * @returns {{more, low, high}} as fractions of the direct arm's cost, where `low` and `high`
 *   bound the difference at about 95%; `low` and `high` are null when a task has fewer than
 *   two priced sessions in an arm. Null when an arm of a task has no cost.
 */
function costDifference(tasks) {
  const pairs = tasks.map(({ arms: [code, direct] }) => ({ code, direct }));
  if (!pairs.length || pairs.some(({ code, direct }) => !code.cost || !direct.cost)) return null;
  const currencies = pairs.flatMap(({ code, direct }) => [
    code.cost.currency,
    direct.cost.currency,
  ]);
  if (new Set(currencies).size > 1) return null;
  const base = mean(pairs.map(({ direct }) => direct.cost.amount));
  if (!(base > 0)) return null;
  const difference = mean(pairs.map(({ code, direct }) => code.cost.amount - direct.cost.amount));
  const spread = pairs.map(({ code, direct }) =>
    code.cost.variance === null || direct.cost.variance === null
      ? null
      : code.cost.variance / code.measured + direct.cost.variance / direct.measured,
  );
  const error = spread.includes(null) ? null : Math.sqrt(sum(spread)) / pairs.length;
  return {
    more: difference / base,
    low: error === null ? null : (difference - INTERVAL * error) / base,
    high: error === null ? null : (difference + INTERVAL * error) / base,
  };
}

const KINDS = ["inputTokens", "outputTokens", "cachedReadTokens", "cachedWriteTokens"];

/** Solves `matrix * x = vector` by elimination; null when the matrix is singular. */
function solve(matrix, vector) {
  const size = vector.length;
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++)
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    if (Math.abs(rows[pivot][column]) < 1e-12) return null;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    for (let row = 0; row < size; row++) {
      if (row === column) continue;
      const factor = rows[row][column] / rows[column][column];
      for (let index = column; index <= size; index++)
        rows[row][index] -= factor * rows[column][index];
    }
  }
  return rows.map((row, index) => row[size] / row[index]);
}

/**
 * What each kind of token cost, worked out from the sessions themselves: the provider reports
 * one cost per turn and four token counts, and a price per kind that explains every session's
 * cost is fitted to them. Shown only when the fit does explain them.
 * @param results sessions with `usage`
 * @returns the price per token by kind, or null when the sessions do not pin one down: too few,
 *   no cost, a negative price, or a fit that misses a session's cost by more than 2%
 */
export function fitPrices(results) {
  const priced = results.filter((result) => result.usage?.cost?.amount > 0);
  const kinds = KINDS.filter((kind) => priced.some((result) => (result.usage[kind] ?? 0) > 0));
  if (!kinds.length || priced.length < kinds.length * 3) return null;
  // Counts in thousands keep the sums in a range elimination handles well.
  const counts = priced.map((result) => kinds.map((kind) => (result.usage[kind] ?? 0) / 1000));
  const costs = priced.map((result) => result.usage.cost.amount);
  const normal = kinds.map((_, a) =>
    kinds.map((_, b) => sum(counts.map((row) => row[a] * row[b]))),
  );
  const target = kinds.map((_, a) => sum(counts.map((row, index) => row[a] * costs[index])));
  const prices = solve(normal, target);
  if (!prices || prices.some((price) => !(price >= 0))) return null;
  const fits = counts.every((row, index) => {
    const fitted = sum(row.map((count, kind) => count * prices[kind]));
    return Math.abs(fitted - costs[index]) <= FIT_TOLERANCE * costs[index];
  });
  if (!fits) return null;
  return Object.fromEntries(kinds.map((kind, index) => [kind, prices[index] / 1000]));
}

/** An arm's average cost per session split by kind of token, at fitted prices. */
const costByKind = (row, prices) =>
  Object.fromEntries(
    Object.entries(prices).map(([kind, price]) => [kind, (row[kind] ?? 0) * price]),
  );

/**
 * Compares the two arms over one provider's results. Success decides first. Spend is judged on
 * what the provider charged, never on a raw token total: most of a turn's tokens are the cached
 * prompt re-read on each model request, which a total counts like fresh input though it is
 * charged at a fraction of it. Without a reported cost, spend is shown and not judged.
 * @param results one per session: {arm, task, checks?: {name, pass}[], error?, usage?,
 *   turnUsage?, toolCalls?}
 * @returns {{arms, tasks, cost, byKind, verdict, reasons}} where `verdict` is `worse` (Code Mode
 *   did measurably worse than direct connectors), `not-worse`, or `undecided` (too little was
 *   measured); `cost` is `costDifference`'s result and `byKind` each arm's cost per session by
 *   kind of token, or null
 */
export function compareArms(results) {
  const of = (arm, task) =>
    results.filter((result) => result.arm === arm && (!task || result.task === task));
  const [code, direct] = ARMS.map((arm) => armRow(arm, of(arm)));
  const tasks = [...new Set(results.map((result) => result.task))].map((task) => ({
    task,
    arms: ARMS.map((arm) => armRow(arm, of(arm, task))),
  }));
  const cost = costDifference(tasks);
  const prices = fitPrices(results);
  const reasons = [];
  let verdict = "not-worse";
  if (code.trials < MIN_TRIALS || direct.trials < MIN_TRIALS) {
    verdict = "undecided";
    reasons.push(
      `Each arm needs ${MIN_TRIALS} completed trials; Code Mode has ${code.trials} and direct has ${direct.trials}.`,
    );
  } else {
    const gap = direct.successRate - code.successRate;
    if (gap > SUCCESS_MARGIN) {
      verdict = "worse";
      reasons.push(
        `Code Mode finished ${percent(code.successRate)} of tasks against ${percent(direct.successRate)} with direct connectors.`,
      );
    }
    if (!cost)
      reasons.push(
        "The provider did not report a cost for every session of both arms, so only task success was judged.",
      );
    else {
      const range =
        cost.low === null ? "" : ` (between ${signed(cost.low)} and ${signed(cost.high)})`;
      // Clear of chance when the whole interval is on one side of no difference.
      const clear = cost.low === null || cost.low > 0;
      if (cost.more > COST_MARGIN && gap >= 0 && clear) {
        verdict = "worse";
        reasons.push(
          `Code Mode cost ${percent(cost.more)} more per session${range} and finished no more tasks.`,
        );
      } else if (cost.more > COST_MARGIN && gap >= 0)
        reasons.push(
          `Code Mode cost ${percent(cost.more)} more per session${range}, which more trials could reverse.`,
        );
      else if (cost.more < 0)
        reasons.push(`Code Mode cost ${percent(-cost.more)} less per session${range}.`);
      if (cost.low === null)
        reasons.push(
          "A task had fewer than two priced sessions in an arm, so the spread is unknown.",
        );
    }
    if (code.measured && direct.measured && (!code.exact || !direct.exact))
      reasons.push("Some token counts are estimates from text size, not provider reports.");
  }
  const lost = code.errors + direct.errors;
  if (lost)
    reasons.push(
      `${lost} of ${results.length} sessions failed to run and are left out, so the arms may not have run the same tasks equally often.`,
    );
  return {
    arms: [code, direct],
    tasks,
    cost,
    byKind: prices ? { code: costByKind(code, prices), direct: costByKind(direct, prices) } : null,
    verdict,
    reasons,
  };
}

const percent = (value) => `${Math.round(value * 100)}%`;
const signed = (value) => `${value > 0 ? "+" : ""}${Math.round(value * 100)}%`;
const count = (value) => (value === null ? "-" : Math.round(value).toLocaleString("en-US"));
const money = (cost) => (cost ? `${cost.amount.toFixed(5)} ${cost.currency}` : "-");
const COLUMNS = [
  ["passed", 8, (row) => `${row.passed}/${row.trials}`],
  ["cost/session", 14, (row) => money(row.cost)],
  ["tool calls", 11, (row) => (row.toolCalls === null ? "-" : row.toolCalls.toFixed(1))],
  ["input", 9, (row) => count(row.inputTokens)],
  ["output", 9, (row) => count(row.outputTokens)],
  ["cache read", 11, (row) => count(row.cachedReadTokens)],
  ["cache write", 12, (row) => count(row.cachedWriteTokens)],
];
const KIND_LABELS = {
  inputTokens: "input",
  outputTokens: "output",
  cachedReadTokens: "cache reads",
  cachedWriteTokens: "cache writes",
};

/** The comparison as lines of text for the terminal. Token columns are averages per session. */
export function comparisonLines({ arms, tasks, byKind, verdict, reasons }) {
  const line = (label, cells) =>
    `${label.padEnd(40)}${cells.map((cell, index) => cell.padStart(COLUMNS[index][1])).join("")}`;
  const row = (label, data) =>
    line(
      label,
      COLUMNS.map(([, , cell]) => cell(data)),
    ) + (data.errors ? `  (${data.errors} failed to run)` : "");
  const kinds = (label, split) =>
    `  ${label}: ${Object.entries(split)
      .map(([kind, amount]) => `${KIND_LABELS[kind]} ${amount.toFixed(5)}`)
      .join(", ")}`;
  const turns = (data) =>
    data.costByTurn
      ? [
          `    cost by turn (${data.arm}): ${data.costByTurn.map((amount) => (amount === null ? "-" : amount.toFixed(5))).join("  ")}`,
        ]
      : [];
  return [
    line(
      "",
      COLUMNS.map(([title]) => title),
    ),
    ...arms.map((data) => row(data.arm, data)),
    ...tasks.flatMap(({ task, arms: rows }) => [
      ...rows.map((data) => row(`  ${task} (${data.arm})`, data)),
      ...rows.flatMap(turns),
    ]),
    ...(byKind
      ? [
          "",
          "Cost per session by kind of token, at prices fitted to these sessions:",
          kinds("code-mode", byKind.code),
          kinds("direct", byKind.direct),
        ]
      : []),
    "",
    {
      worse: "Verdict: Code Mode did measurably worse than direct connectors for this provider.",
      "not-worse": "Verdict: Code Mode did not do measurably worse than direct connectors.",
      undecided: "Verdict: undecided.",
    }[verdict],
    ...reasons.map((reason) => `  ${reason}`),
  ];
}

/** Where one provider's committed measurement at one tool-list size lives. */
export const measurementPath = (provider, extraTools) =>
  `evals/measurements/code-mode-${provider.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${extraTools}-tools.json`;

/**
 * What a measurement commits: counts, rates and token averages. No prompt, reply or tool text.
 * @param run {provider, requestedModel, models, trials, extraTools, sets, comparison, recordedAt}
 */
export function measurementRecord(run) {
  return {
    version: 2,
    measurement: "code-mode",
    provider: run.provider,
    requestedModel: run.requestedModel ?? null,
    models: run.models,
    trialsPerCase: run.trials,
    extraTools: run.extraTools,
    sets: run.sets,
    recordedAt: run.recordedAt,
    rule: { minTrials: MIN_TRIALS, successMargin: SUCCESS_MARGIN, costMargin: COST_MARGIN },
    ...run.comparison,
  };
}
