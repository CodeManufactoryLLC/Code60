import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as contracts from "../src/contracts/index.js";
import {
  caseThreshold,
  promptFingerprint,
  promptText,
  recordFailures,
  recordPath,
} from "./eval-records.mjs";

// Prompt eval governance check (EVAL-* in knowledge/governance/prompt-eval-standards.md). Every
// catalog prompt needs coverage, and every eval-covered prompt needs a committed record for its
// current text that meets its thresholds. Makes no model calls. Run with tsx so it reads src/.
// Usage: npm run check:prompt-evals          (fails on any problem)
//        npm run evals:status                (a table per prompt, and what to run)

const root = fileURLToPath(new URL("..", import.meta.url));

/** Every committed record, keyed by eval name; a name with no file maps to undefined. */
export function loadRecords(base = root) {
  const records = Object.fromEntries(contracts.PROMPT_EVALS.map(({ name }) => [name, undefined]));
  const directory = join(base, "evals", "records");
  if (!existsSync(directory)) return records;
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".json")))
    records[file.slice(0, -".json".length)] = JSON.parse(
      readFileSync(join(directory, file), "utf8"),
    );
  return records;
}

const readFile = (path) => {
  const file = join(root, path);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
};

/** One line per catalog prompt: how it is covered and whether its evidence is current. */
export function statusRows(records) {
  return contracts.INTERNAL_PROMPT_IDS.map((id) => {
    const coverage = contracts.PROMPT_EVAL_COVERAGE[id];
    if (!coverage) return { id, coverage: "none", state: "MISSING" };
    if (coverage.kind === "render") return { id, coverage: `render ${coverage.test}`, state: "ok" };
    if (coverage.kind === "waiver")
      return { id, coverage: `waiver until ${coverage.expires}`, state: "waived" };
    const current = promptFingerprint(promptText(contracts, id));
    const accepted = new Set([id, ...(coverage.via ?? [])]);
    const evals = coverage.evals.map((name) => {
      const record = records[name];
      if (!record) return { name, state: "no record" };
      if (record.prompts?.[id] !== current) return { name, state: "stale" };
      const cases = record.cases.filter((row) => accepted.has(row.promptId));
      if (!cases.length) return { name, state: "no case" };
      const below = cases.filter((row) => {
        const { minTrials, minPassRate } = caseThreshold(contracts, name, row.id);
        return row.trials < minTrials || row.passed / row.trials + 1e-9 < minPassRate;
      });
      const passed = cases.reduce((sum, row) => sum + row.passed, 0);
      const trials = cases.reduce((sum, row) => sum + row.trials, 0);
      return {
        name,
        state: below.length ? "below threshold" : "ok",
        detail: `${passed}/${trials} on ${record.models.join(", ") || "unreported model"}, ${record.recordedAt.slice(0, 10)}`,
      };
    });
    const state = evals.every((item) => item.state === "ok")
      ? "ok"
      : evals.find((item) => item.state !== "ok").state;
    return {
      id,
      coverage: evals.map((item) => `${item.name} (${item.detail ?? item.state})`).join("; "),
      state,
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const records = loadRecords();
  const today = new Date().toISOString().slice(0, 10);
  if (process.argv.includes("--status")) {
    for (const row of statusRows(records))
      console.log(`${row.state.padEnd(16)} ${row.id.padEnd(36)} ${row.coverage}`);
    const commands = new Set(
      statusRows(records)
        .filter((row) => !["ok", "waived"].includes(row.state))
        .flatMap((row) =>
          (contracts.PROMPT_EVAL_COVERAGE[row.id]?.evals ?? []).map((name) => {
            const { script } = contracts.PROMPT_EVALS.find((item) => item.name === name);
            return `npm run ${script} -- --record --model <pinned model>`;
          }),
        ),
    );
    if (commands.size) console.log(`\nTo refresh the evidence:\n${[...commands].join("\n")}`);
  }
  const failures = recordFailures({ contracts, records, readFile, today });
  if (failures.length) {
    console.error(
      `Prompt eval check failed (${failures.length}). See knowledge/operations/prompt-evals.md:`,
    );
    for (const line of failures) console.error(`- ${line}`);
    process.exitCode = 1;
  } else
    console.log(
      `Prompt evals: ${contracts.INTERNAL_PROMPT_IDS.length} catalog prompts covered; records in ${recordPath("*")} are current and meet their thresholds.`,
    );
}
