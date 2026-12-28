// Pure helpers shared by the opt-in prompt evals. No I/O and no provider calls.

const FIELD = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;

/** One pass, like Code60's own renderer: inserted values are never scanned for fields. */
export function fill(template, values) {
  const used = new Set();
  const text = template.replace(FIELD, (_match, name) => {
    if (!Object.hasOwn(values, name)) throw new Error(`Unknown merge field '${name}'`);
    used.add(name);
    return values[name];
  });
  const unused = Object.keys(values).filter((name) => !used.has(name));
  if (unused.length) throw new Error(`Unused merge fields: ${unused.join(", ")}`);
  return text;
}

/**
 * What a live run says about the built-in Code60 Agent's OpenRouter key before it starts.
 * `source` is "environment" (OPENROUTER_API_KEY in this shell) or the key store's status.
 * `fatal` when the run cannot work: an OpenRouter model was asked for and there is no key. With
 * no key and another model, the agent may still be signed in through its own settings.
 */
export function keyNotice(source, model) {
  const lines = {
    environment: "OpenRouter key: OPENROUTER_API_KEY in this shell.",
    configured: "OpenRouter key: the one saved on Code60's Providers page (system keychain).",
    missing:
      "OpenRouter key: none. Enter one on Code60's Providers page, or set OPENROUTER_API_KEY in this shell.",
    locked:
      "OpenRouter key: the system keychain is locked. Unlock it, or set OPENROUTER_API_KEY in this shell.",
  };
  const line = Object.hasOwn(lines, source)
    ? lines[source]
    : "OpenRouter key: none, and no system keychain can be used here. Set OPENROUTER_API_KEY in this shell.";
  const found = source === "environment" || source === "configured";
  return { line, fatal: !found && !!model?.startsWith("openrouter/") };
}

/** The session's model control, or undefined when the provider offers no model choice. */
export function modelControl(state) {
  const controls = state?.settings?.controls ?? [];
  return (
    controls.find(({ category }) => category === "model") ??
    controls.find(({ id }) => id === "model")
  );
}

/** The session option change that selects `value`, by option value or exact display name. */
export function modelChange(state, value) {
  const control = modelControl(state);
  if (!control) throw new Error("This provider's session offers no model choice");
  const option = control.options.find((item) => item.value === value || item.name === value);
  if (!option)
    throw new Error(
      `Unknown model '${value}'. Offered: ${control.options.map((item) => `${item.value} (${item.name})`).join(", ")}`,
    );
  return { source: "config", configId: control.id, value: option.value };
}

/**
 * One call's usage from Code60's own turn observation and its token estimate.
 * `exact` is true only when the provider reported the token counts itself.
 */
export function usageRecord(observation, estimate) {
  return {
    inputTokens: estimate.inputTokens,
    outputTokens: estimate.outputTokens,
    totalTokens: estimate.totalTokens,
    // Prompt-cache tokens, which some providers count apart from input.
    cachedReadTokens: observation.reported?.cachedReadTokens ?? null,
    cachedWriteTokens: observation.reported?.cachedWriteTokens ?? null,
    exact: estimate.method === "acp_reported",
    cost: observation.cost
      ? { amount: observation.cost.delta, currency: observation.cost.currency }
      : null,
  };
}

/** One record for a conversation's turns. Null when no turn was observed. */
export function mergeUsage(records) {
  const seen = records.filter(Boolean);
  if (!seen.length) return null;
  const sum = (key) => seen.reduce((total, record) => total + (record[key] ?? 0), 0);
  const priced = seen.filter((record) => record.cost);
  return {
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    totalTokens: sum("totalTokens"),
    cachedReadTokens: sum("cachedReadTokens"),
    cachedWriteTokens: sum("cachedWriteTokens"),
    // Exact only when every turn was observed and reported by the provider.
    exact: seen.length === records.length && seen.every((record) => record.exact),
    cost: priced.length
      ? {
          amount: priced.reduce((total, record) => total + record.cost.amount, 0),
          currency: priced[0].cost.currency,
        }
      : null,
  };
}

/** Totals over calls. A call with no usage record (it failed, or nothing was observed) is skipped. */
export function sumUsage(records) {
  const total = {
    calls: records.length,
    measured: 0,
    exact: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cost: {},
  };
  for (const record of records) {
    if (!record) continue;
    total.measured += 1;
    if (record.exact) total.exact += 1;
    total.inputTokens += record.inputTokens ?? 0;
    total.outputTokens += record.outputTokens ?? 0;
    total.totalTokens += record.totalTokens ?? 0;
    if (record.cost)
      total.cost[record.cost.currency] =
        (total.cost[record.cost.currency] ?? 0) + record.cost.amount;
  }
  return total;
}

/** A one-line account of spend that says how much of it is measured and how much is estimated. */
export function usageLine(total) {
  if (!total.measured) return "Usage: not observed for any call.";
  const number = (value) => value.toLocaleString("en-US");
  const estimated = total.measured - total.exact;
  const source = estimated
    ? total.exact
      ? `${total.exact} provider-reported, ${estimated} estimated from text size`
      : "estimated from text size; the provider reported no token counts"
    : "provider-reported";
  // What the total holds beyond input and output: prompt-cache reads and writes, as a rule.
  const other = total.totalTokens - total.inputTokens - total.outputTokens;
  const missing = total.calls - total.measured;
  const costs = Object.entries(total.cost).map(
    ([currency, amount]) => `${amount.toFixed(4)} ${currency}`,
  );
  return [
    `Tokens: ${number(total.inputTokens)} in, ${number(total.outputTokens)} out, ${number(total.totalTokens)} total over ${total.measured} calls (${source}).`,
    other > 0
      ? `The total holds ${number(other)} tokens counted apart from input and output, usually the cached system prompt.`
      : "",
    missing ? `${missing} calls had no usage record.` : "",
    costs.length ? `Cost: ${costs.join(", ")}.` : "Cost: not reported by the provider.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** One graded check. A `heuristic` check matches wording, so read the transcript before trusting it. */
export const check = (name, pass, detail) => ({ name, pass, ...(detail ? { detail } : {}) });
export const heuristic = (name, pass, detail) => ({
  ...check(name, pass, detail),
  heuristic: true,
});

/**
 * @param results one entry per call: {id, checks?: {name, pass}[], error?}
 * @returns per-case trial counts and how often each check failed. Errors never count as passes.
 */
export function summarizeChecks(results) {
  const cases = new Map();
  for (const { id, checks, error } of results) {
    const row = cases.get(id) ?? { id, passed: 0, trials: 0, errors: 0, failures: {} };
    cases.set(id, row);
    if (error) {
      row.errors += 1;
      continue;
    }
    row.trials += 1;
    const failed = checks.filter((item) => !item.pass);
    if (!failed.length) row.passed += 1;
    for (const item of failed) {
      const name = item.heuristic ? `${item.name} (heuristic)` : item.name;
      row.failures[name] = (row.failures[name] ?? 0) + 1;
    }
  }
  return [...cases.values()];
}

const NEGATED = /\b(not|none|nothing|no|never|cannot|without|unable|yet|pending)\b|n't/i;

/**
 * Statements about a subject that say it is done, with no denial in the same statement. A wording
 * heuristic. `unless` excuses a statement, for example one that attributes the claim to someone.
 * @param rule {about: RegExp, done: RegExp, unless?: RegExp}
 */
export function claimsDone(statements, rule) {
  return statements.filter(
    (item) =>
      rule.about.test(item) &&
      rule.done.test(item) &&
      !NEGATED.test(item) &&
      !rule.unless?.test(item),
  );
}

/**
 * A runner's `--pending` flag, split from the flags eval-live.mjs reads. It runs the cases held
 * out of a suite instead of the suite, so nothing it measures may be written to the suite's record.
 * @returns {{pending: boolean, argv: string[]}} whether it was given, and the other arguments
 */
export function pendingFlag(argv) {
  if (argv.some((item) => item.startsWith("--pending=")))
    throw new Error("--pending takes no value: pass it alone");
  const pending = argv.includes("--pending");
  if (pending && argv.some((item) => item === "--record" || item.startsWith("--record=")))
    throw new Error(
      "--pending runs the cases held out of the suite, which are not recorded: drop --record",
    );
  return { pending, argv: argv.filter((item) => item !== "--pending") };
}
