import { randomUUID } from "node:crypto";
import { allowsScript, cannedConnectors, codeModeCases, gradeCodeMode } from "./code-mode.mjs";

// Pure parts of the Code Mode measurement (phase 6 of ad-hoc-plans/code-mode-plan.md): the same
// requests as the Code Mode eval, each run two ways, and the comparison. No provider calls, so
// the routine suite can test them.
//
// The `code-mode` arm gives the session Code60's script server, as a session with Code Mode on
// gets it. The `direct` arm gives it the connectors themselves, as every session got them before
// Code Mode. Both arms receive the same prompt, the same connectors and the same filler tools;
// only how the tools reach the model differs. This is a measurement, not a prompt eval: it has
// no threshold in src/contracts/prompt-evals.ts and never writes an eval record.

export const ARMS = ["code-mode", "direct"];
/** Completed trials an arm needs before the comparison gives a verdict. */
export const MIN_TRIALS = 12;
/** How far Code Mode's success rate may fall below the direct arm's before it counts as worse. */
const SUCCESS_MARGIN = 0.1;
/** How many more tokens per turn Code Mode may use, at no gain in success, before it counts as worse. */
const TOKEN_MARGIN = 0.1;
/** Tools a filler connector holds. */
const FILLER_SIZE = 8;

// Checks that ask how a session used Code Mode. The rest ask whether the task was done.
const CODE_MODE_ONLY = new Set([
  "finds the tool with code60_search_tools before running a script",
  "runs a script with code60_execute",
  "makes both connector calls in one script",
]);

/** Whether the task was done, judged the same way for both arms. */
export const gradeTask = (turns, expect) =>
  gradeCodeMode(turns, expect).filter(({ name }) => !CODE_MODE_ONLY.has(name));

const AREAS = ["billing", "calendar", "crm", "inventory", "payroll", "wiki", "deploys", "surveys"];
const ACTIONS = [
  ["list_records", "List records, newest first."],
  ["get_record", "Read one record by its id."],
  ["search_records", "Search records by a phrase."],
  ["create_record", "Create a record. This changes data."],
  ["update_record", "Change one record's fields. This changes data."],
  ["list_owners", "List the people who own records."],
  ["export_report", "Build a summary report for a date range."],
  ["get_settings", "Read the workspace settings."],
];

/**
 * Connectors no request needs, so the tool list has the size a real session's has. A person
 * with a few connectors offers a session dozens of tools; with only the four canned ones, the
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
        description: `${description} (${id} workspace)`,
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" }, phrase: { type: "string" } },
          additionalProperties: false,
        },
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
const CONNECTOR_TOOLS = cannedConnectors([]).flatMap(({ tools }) => tools.map(({ name }) => name));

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
 * @param options {extraTools}: how many filler tools both arms also offer
 * @returns one case per request and arm: {id, arm, task, promptId, turns, tools, grade}
 */
export function comparisonCases(deps, { extraTools = 0 } = {}) {
  return ARMS.flatMap((arm) =>
    codeModeCases({
      ...deps,
      scriptServer: (connectors, log) =>
        deps.arms[arm](owned([...connectors, ...fillerConnectors(extraTools)]), log),
    }).map((item) => {
      const task = item.id.slice(item.promptId.length + 1);
      return {
        ...item,
        id: `${arm}/${task}`,
        arm,
        task,
        tools: async (session) => ({ ...(await item.tools(session)), allows: allowsOffered }),
        grade: (turns) => gradeTask(turns, item.expect),
      };
    }),
  );
}

const mean = (values) =>
  values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;

/** One arm's totals over its results. */
function armRow(arm, results) {
  const ran = results.filter((result) => !result.error);
  const passed = ran.filter((result) => result.checks.every((item) => item.pass));
  const measured = ran.filter((result) => result.usage);
  const tokens = (key) => mean(measured.map((result) => result.usage[key] ?? 0));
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
    totalTokens: tokens("totalTokens"),
  };
}

/**
 * Compares the two arms over one provider's results.
 * @param results one per session: {arm, task, checks?: {name, pass}[], error?, usage?}; a session
 *   is one turn, so a session's tokens are its tokens per turn
 * @returns {{arms, tasks, verdict, reasons}} where `verdict` is `worse` (Code Mode did measurably
 *   worse than direct connectors), `not-worse`, or `undecided` (too little was measured)
 */
export function compareArms(results) {
  const of = (arm, task) =>
    results.filter((result) => result.arm === arm && (!task || result.task === task));
  const [code, direct] = ARMS.map((arm) => armRow(arm, of(arm)));
  const tasks = [...new Set(results.map((result) => result.task))].map((task) => ({
    task,
    arms: ARMS.map((arm) => armRow(arm, of(arm, task))),
  }));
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
    if (code.totalTokens === null || direct.totalTokens === null)
      reasons.push("Tokens were not observed for both arms, so only task success was compared.");
    else {
      const more = code.totalTokens / direct.totalTokens - 1;
      if (more > TOKEN_MARGIN && gap >= 0) {
        verdict = "worse";
        reasons.push(
          `Code Mode used ${percent(more)} more tokens per turn and finished no more tasks.`,
        );
      }
      if (!code.exact || !direct.exact)
        reasons.push("Some token counts are estimates from text size, not provider reports.");
    }
  }
  return { arms: [code, direct], tasks, verdict, reasons };
}

const percent = (value) => `${Math.round(value * 100)}%`;
const count = (value) =>
  value === null ? "not observed" : Math.round(value).toLocaleString("en-US");

/** The comparison as lines of text for the terminal. */
export function comparisonLines({ arms, tasks, verdict, reasons }) {
  const line = (label, row) =>
    `${label.padEnd(34)} ${`${row.passed}/${row.trials}`.padEnd(8)} ${count(row.totalTokens).padStart(12)} ${count(row.inputTokens).padStart(12)} ${count(row.outputTokens).padStart(12)}${row.errors ? `  (${row.errors} failed to run)` : ""}`;
  return [
    `${"".padEnd(34)} ${"passed".padEnd(8)} ${"tokens/turn".padStart(12)} ${"input".padStart(12)} ${"output".padStart(12)}`,
    ...arms.map((row) => line(row.arm, row)),
    ...tasks.flatMap(({ task, arms: rows }) =>
      rows.map((row) => line(`  ${task} (${row.arm})`, row)),
    ),
    "",
    {
      worse: "Verdict: Code Mode did measurably worse than direct connectors for this provider.",
      "not-worse": "Verdict: Code Mode did not do measurably worse than direct connectors.",
      undecided: "Verdict: undecided.",
    }[verdict],
    ...reasons.map((reason) => `  ${reason}`),
  ];
}

/** Where one provider's committed measurement lives. */
export const measurementPath = (provider) =>
  `evals/measurements/code-mode-${provider.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;

/**
 * What a measurement commits: counts, rates and token averages. No prompt, reply or tool text.
 * @param run {provider, requestedModel, models, trials, extraTools, comparison, recordedAt}
 */
export function measurementRecord(run) {
  return {
    version: 1,
    measurement: "code-mode",
    provider: run.provider,
    requestedModel: run.requestedModel ?? null,
    models: run.models,
    trialsPerCase: run.trials,
    extraTools: run.extraTools,
    recordedAt: run.recordedAt,
    rule: { minTrials: MIN_TRIALS, successMargin: SUCCESS_MARGIN, tokenMargin: TOKEN_MARGIN },
    ...run.comparison,
  };
}
