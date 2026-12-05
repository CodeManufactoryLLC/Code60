import { createHash } from "node:crypto";

// Committed prompt eval records and the rules they are checked against (EVAL-* in
// knowledge/governance/prompt-eval-standards.md). Pure: every function takes the prompt contracts
// as a parameter, so the routine suite checks src/ while the live runners pass dist/. No provider
// calls and no file access here.

/** Where a record is committed, relative to the repository root. */
export const recordPath = (name) => `evals/records/${name}.json`;

const DAY_MS = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISSUE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/;
const day = (text) => Date.parse(`${text}T00:00:00Z`);
// Pass rates such as 2/3 are compared with a little room for rounding.
const EPSILON = 1e-9;

/** The text a prompt's eval is judged on: its built-in default, as Code60 ships it. */
export function promptText(contracts, id) {
  const entry = contracts.findPromptCatalogEntry(id);
  if (!entry) throw new Error(`Unknown prompt catalog ID '${id}'`);
  if (!entry.editable) return entry.builtInText;
  const template = contracts.DEFAULT_PROMPT_TEMPLATES[id];
  return id === "contract.operating" ? contracts.assembleOperatingContract(template) : template;
}

/** Literal pieces of a catalog text: split at merge fields and line breaks, short ones dropped. */
export function textFragments(text, annotations = []) {
  return text
    .split(/\{\{\s*[A-Za-z][A-Za-z0-9]*\s*\}\}|\n/)
    .map((piece) => piece.trim())
    .filter((piece) => piece.length >= 12 && !annotations.includes(piece));
}

/**
 * Catalog copies whose text no longer matches the code that builds it (EVAL-1.1.3).
 * @param readSource returns a source file's text, or undefined when it does not exist
 */
export function copyFailures(contracts, readSource) {
  const failures = [];
  for (const [id, { files, annotations }] of Object.entries(contracts.PROMPT_TEXT_COPIES)) {
    const entry = contracts.findPromptCatalogEntry(id);
    if (!entry || entry.editable) {
      failures.push(
        `${id}: PROMPT_TEXT_COPIES names a prompt that is not a read-only catalog entry`,
      );
      continue;
    }
    const sources = files.map((file) => [file, readSource(file)]);
    for (const [file, text] of sources)
      if (text === undefined) failures.push(`${id}: copy source ${file} does not exist`);
    for (const fragment of textFragments(entry.builtInText, annotations))
      if (!sources.some(([, text]) => text?.includes(fragment)))
        failures.push(
          `${id}: catalog text no longer matches ${files.join(" or ")}; update the catalog entry to the text sent, then rerun its evals: "${fragment.slice(0, 80)}"`,
        );
  }
  return failures;
}

export function promptFingerprint(text) {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

/** Every prompt whose coverage names this eval, with its current fingerprint. */
export function evalPrompts(contracts, name) {
  const prompts = {};
  for (const [id, coverage] of Object.entries(contracts.PROMPT_EVAL_COVERAGE))
    if (coverage.kind === "eval" && coverage.evals.includes(name))
      prompts[id] = promptFingerprint(promptText(contracts, id));
  return prompts;
}

function findEval(contracts, name) {
  const definition = contracts.PROMPT_EVALS.find((item) => item.name === name);
  if (!definition)
    throw new Error(`'${name}' is not in PROMPT_EVALS (src/contracts/prompt-evals.ts)`);
  return definition;
}

/** The threshold one case is held to: its tier's default, or a live override. */
export function caseThreshold(contracts, name, caseId) {
  const base = contracts.PROMPT_EVAL_THRESHOLDS[findEval(contracts, name).tier];
  const override = contracts.PROMPT_EVAL_CASE_OVERRIDES.find(
    (item) => item.eval === name && item.case === caseId,
  );
  return override ? { ...base, minPassRate: override.minPassRate, override } : base;
}

/**
 * Cases that miss their threshold. Each row is `{id, promptId, passed, trials, errors}`: trials
 * that completed, how many passed every check, and how many failed to run.
 */
export function caseFailures(contracts, name, cases) {
  const failures = [];
  for (const row of cases) {
    const { minTrials, minPassRate } = caseThreshold(contracts, name, row.id);
    if (row.trials < minTrials)
      failures.push(
        `${name} ${row.id}: ${row.trials} completed trial(s), at least ${minTrials} needed${row.errors ? ` (${row.errors} failed to run)` : ""}`,
      );
    else if (row.passed / row.trials + EPSILON < minPassRate)
      failures.push(
        `${name} ${row.id}: passed ${row.passed}/${row.trials}, below the threshold of ${formatRate(minPassRate)}`,
      );
  }
  return failures;
}

const formatRate = (rate) => `${Math.round(rate * 1000) / 10}%`;

/**
 * The committed summary of one full live run. It holds counts only: no prompts, replies or
 * transcripts, which stay private in test-results/ (EVAL-3.1.3).
 */
export function buildRecord(
  contracts,
  { name, provider, requestedModel, models, trials, cases, usage, recordedAt },
) {
  findEval(contracts, name);
  return {
    version: 1,
    eval: name,
    recordedAt,
    provider,
    requestedModel: requestedModel ?? null,
    models: [...models].sort(),
    trials,
    prompts: evalPrompts(contracts, name),
    cases: cases
      .map(({ id, promptId, passed, trials: done, errors }) => ({
        id,
        promptId,
        passed,
        trials: done,
        errors,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    usage: usage
      ? {
          calls: usage.calls,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
          cost: usage.cost,
        }
      : null,
  };
}

function exceptionFailures(label, item, today, maxDays) {
  const failures = [];
  const fail = (message) => failures.push(`${label}: ${message}`);
  if (typeof item.reason !== "string" || !item.reason.trim()) fail("reason is required");
  if (typeof item.owner !== "string" || !item.owner.trim()) fail("owner is required");
  if (!ISSUE.test(item.issue ?? "")) fail("issue must be a GitHub issue URL");
  if (!DATE.test(item.added ?? "") || !DATE.test(item.expires ?? "")) {
    fail("added and expires must be YYYY-MM-DD dates");
    return failures;
  }
  const length = (day(item.expires) - day(item.added)) / DAY_MS;
  if (length < 0) fail("expires is before added");
  if (length > maxDays) fail(`runs ${length} days; at most ${maxDays} are allowed`);
  if (day(item.added) > day(today)) fail("added is in the future");
  if (day(item.expires) < day(today))
    fail(
      `expired on ${item.expires}; build the eval, fix the prompt, or re-justify with new dates`,
    );
  return failures;
}

/**
 * Every way the registry, the committed records and the catalog disagree with the rules.
 * @param input.records map of eval name to its parsed record, or undefined when none is committed
 * @param input.readFile returns a repository file's text, or undefined when it does not exist
 * @param input.today YYYY-MM-DD
 */
export function recordFailures({ contracts, records, readFile, today }) {
  const maxDays = contracts.PROMPT_EVAL_WAIVER_MAX_DAYS;
  const failures = [];
  const catalog = new Set(contracts.INTERNAL_PROMPT_IDS);
  const coverage = contracts.PROMPT_EVAL_COVERAGE;
  const evals = new Map(contracts.PROMPT_EVALS.map((item) => [item.name, item]));
  const rerun = (name) => {
    const definition = evals.get(name);
    return definition ? `npm run ${definition.script} -- --record` : `the ${name} eval`;
  };

  for (const id of catalog)
    if (!Object.hasOwn(coverage, id))
      failures.push(`${id}: no entry in PROMPT_EVAL_COVERAGE (src/contracts/prompt-evals.ts)`);
  for (const id of Object.keys(coverage))
    if (!catalog.has(id)) failures.push(`${id}: has coverage but is not in the prompt catalog`);

  for (const [id, item] of Object.entries(coverage)) {
    if (!catalog.has(id)) continue;
    if (item.kind === "waiver") {
      failures.push(...exceptionFailures(`${id} waiver`, item, today, maxDays));
      continue;
    }
    if (item.kind === "render") {
      const text = readFile(item.test);
      if (text === undefined) failures.push(`${id}: render test ${item.test} does not exist`);
      else if (!text.includes(item.marker))
        failures.push(`${id}: render test ${item.test} does not mention '${item.marker}'`);
      continue;
    }
    if (item.kind !== "eval" || !item.evals.length) {
      failures.push(`${id}: coverage must be an eval, a render test or a waiver`);
      continue;
    }
    if (!item.claim?.trim()) failures.push(`${id}: coverage needs a claim`);
    const accepted = new Set([id, ...(item.via ?? [])]);
    const current = promptFingerprint(promptText(contracts, id));
    for (const name of item.evals) {
      if (!evals.has(name)) {
        failures.push(`${id}: names '${name}', which is not in PROMPT_EVALS`);
        continue;
      }
      const record = records[name];
      if (!record) {
        failures.push(`${id}: no committed record for ${name}; run ${rerun(name)}`);
        continue;
      }
      if (record.prompts?.[id] !== current)
        failures.push(
          `${id}: changed since ${name} was recorded on ${record.recordedAt?.slice(0, 10) ?? "an unknown date"}; run ${rerun(name)}`,
        );
      if (!record.cases?.some((row) => accepted.has(row.promptId)))
        failures.push(`${id}: ${name} has no case for this prompt; add one and run ${rerun(name)}`);
    }
  }

  for (const [name, record] of Object.entries(records)) {
    if (!record) continue;
    if (!evals.has(name)) {
      failures.push(`${recordPath(name)}: '${name}' is not in PROMPT_EVALS; delete the record`);
      continue;
    }
    if (record.version !== 1 || record.eval !== name || !Array.isArray(record.cases)) {
      failures.push(`${recordPath(name)}: not a version 1 record for ${name}`);
      continue;
    }
    if (!record.cases.length) failures.push(`${recordPath(name)}: holds no cases`);
    for (const line of caseFailures(contracts, name, record.cases))
      failures.push(`${line}; fix the prompt and run ${rerun(name)}`);
  }

  failures.push(...copyFailures(contracts, readFile));

  const safety = new Set(contracts.SAFETY_CRITICAL_PROMPT_IDS);
  for (const item of contracts.PROMPT_EVAL_CASE_OVERRIDES) {
    const label = `override ${item.eval} ${item.case}`;
    failures.push(...exceptionFailures(label, item, today, maxDays));
    if (!evals.has(item.eval)) failures.push(`${label}: unknown eval`);
    if (!(item.minPassRate >= 0 && item.minPassRate < 1))
      failures.push(`${label}: minPassRate must be at least 0 and below 1`);
    const row = records[item.eval]?.cases?.find((entry) => entry.id === item.case);
    if (!row) failures.push(`${label}: the record has no such case`);
    else if (safety.has(row.promptId) || [...safety].some((id) => item.case.startsWith(id)))
      failures.push(`${label}: cases on safety-critical prompts cannot be lowered`);
  }
  return failures;
}
