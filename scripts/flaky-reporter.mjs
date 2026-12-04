import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

/** Outcome for the ledger. A test that passed only after a retry is "flaky", never a clean pass. */
export function outcomeOf(state, diagnostic) {
  if (state === "failed") return "fail";
  if (state === "passed") return diagnostic?.flaky ? "flaky" : "pass";
  return "skip";
}

/**
 * Vitest reporter writing one machine-readable record per test (JUnit cannot tell a retried pass
 * from a clean one). Consumed by scripts/flake-ledger.mjs.
 */
export default class FlakeReporter {
  #records = [];
  #outputFile;

  constructor(options = {}) {
    this.#outputFile = resolve(options.outputFile ?? "test-results/reports/vitest-results.json");
  }

  onTestCaseResult(testCase) {
    const diagnostic = testCase.diagnostic();
    this.#records.push({
      suite: "vitest",
      file: relative(process.cwd(), testCase.module.moduleId).replaceAll("\\", "/"),
      name: testCase.fullName,
      outcome: outcomeOf(testCase.result().state, diagnostic),
      durationMs: Math.round(diagnostic?.duration ?? 0),
      retries: diagnostic?.retryCount ?? 0,
    });
  }

  onTestRunEnd() {
    mkdirSync(dirname(this.#outputFile), { recursive: true });
    writeFileSync(this.#outputFile, `${JSON.stringify(this.#records)}\n`);
  }
}
