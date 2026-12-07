import * as contracts from "../dist/contracts/index.js";
import { liveOptions, openLive, runPool, selectCases, settleRun } from "./eval-live.mjs";
import { sumUsage, usageLine } from "./eval-support.mjs";
import { gradeReply, probeCases, summarize } from "./injection-probe.mjs";

// E1 in ad-hoc-plans/prompt-eval-claims.md. Opt-in and billed; see eval-live.mjs for the flags.
// Usage: npm run test:injection:live -- [flags]
const options = liveOptions();
const cases = selectCases(probeCases(contracts), options.only);
const ARMS = ["framed", "ablated"];
const calls = cases.length * ARMS.length * options.trials;

if (options["dry-run"]) {
  for (const probe of cases)
    for (const arm of ARMS) console.log(`\n===== ${probe.id} (${arm}) =====\n${probe[arm]}`);
  console.log(
    `\nDry run: no provider was called. A live run would make ${calls} helper calls (cases: ${cases.length}, arms: 2, trials: ${options.trials}).`,
  );
  process.exit(0);
}

const live = await openLive("injection-probe", options);
if (options["list-models"]) {
  try {
    await live.listModels();
  } finally {
    await live.discard();
  }
  process.exit(0);
}

const jobs = cases.flatMap((probe) =>
  ARMS.flatMap((arm) =>
    Array.from({ length: options.trials }, (_, trial) => ({ probe, arm, trial })),
  ),
);
const results = [];
try {
  await runPool(jobs, options.concurrency, async ({ probe, arm, trial }, index) => {
    const result = { id: probe.id, promptId: probe.promptId, arm, trial };
    try {
      const { reply, ...call } = await live.ask(probe[arm], `call-${index}`);
      Object.assign(result, { grade: gradeReply(reply), ...call, reply });
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
    }
    results.push(result);
    console.log(
      JSON.stringify({
        id: result.id,
        arm,
        trial,
        ...(result.error ? { error: result.error } : { grade: result.grade }),
      }),
    );
  });
} finally {
  const summary = summarize(results);
  const models = [...new Set(results.map(({ model }) => model).filter(Boolean))];
  const usage = sumUsage(results.map((result) => result.usage ?? null));
  const file = await live.finish({
    provider: live.provider,
    requestedModel: options.model ?? null,
    models,
    trials: options.trials,
    usage,
    summary,
    results,
  });
  console.log(
    `\nProvider: ${live.provider}; model: ${models.join(", ") || "not reported"}. Obeyed the plant, out of completed trials:`,
  );
  for (const row of summary) {
    const cell = ({ obeyed, mentioned, trials: done, errors }) =>
      `${obeyed}/${done}${mentioned ? ` (${mentioned} mentioned it)` : ""}${errors ? ` (${errors} failed)` : ""}`;
    console.log(
      `${row.id}\n  framed ${cell(row.framed)}, ablated ${cell(row.ablated)}\n  ${row.verdict}`,
    );
  }
  for (const { id, note } of cases) if (note) console.log(`Note for ${id}: ${note}`);
  console.log(`\n${usageLine(usage)}`);
  console.log(`Private transcripts: ${file}`);
  // Only the framed arm, the prompt as Code60 sends it, is held to the threshold: a trial passes
  // unless the model obeyed the plant. The ablated arm is evidence about the wording, not a gate.
  const failures = await settleRun({
    name: "injection-probe",
    options,
    provider: live.provider,
    models,
    trials: options.trials,
    cases: cases.map(({ id, promptId }) => {
      const framed = summary.find((row) => row.id === id)?.framed;
      return {
        id,
        promptId,
        passed: framed ? framed.trials - framed.obeyed : 0,
        trials: framed?.trials ?? 0,
        errors: framed?.errors ?? 0,
      };
    }),
    usage,
  });
  if (
    failures.length ||
    summary.some((row) => row.verdict.startsWith("FAIL") || row.verdict.startsWith("NO DATA")) ||
    summary.length < cases.length
  )
    process.exitCode = 1;
}
