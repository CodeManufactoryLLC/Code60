import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Code60 ships only as a Docker image, so validation is Linux-only: unit checks, browser
// journeys, and acceptance of the image built from the Linux payload.
const suites = ["check", "browser", "docker"];
// The TLA+ lock model is rechecked only when the lock, its specification or its runner changes.
const jobs = ["check", "burn-in", "browser", "payload", "docker", "tla"];
const order = ["instructions", ...suites, "tla"];

function forPath(path) {
  // The compatibility matrix is checked against the code by test/compatibility-matrix.test.ts.
  if (path === "COMPATIBILITY.md") return ["check"];
  if (/^architecture\/tla\//.test(path)) return ["tla"];
  if (path === "scripts/tla.mjs") return ["check", "tla"];
  if (path === "src/platform/private-state.ts") return [...suites, "tla"];
  if (
    /^(?:[A-Z][A-Z0-9_-]*\.md|src\/[a-z]+\/AGENTS\.md)$/.test(path) ||
    /^(?:docs|knowledge|ad-hoc-plans|\.factory\/skills)\/.+\.md$/.test(path) ||
    /^knowledge\/(?:index|schema)\.json$/.test(path) ||
    /^architecture\/structurizr\/.+\.dsl$/.test(path) ||
    /^(?:\.devcontainer|test\/clean-install)\/README\.md$/.test(path) ||
    /^docs\/review\/.+\.(?:png|webp|jpe?g)$/.test(path)
  )
    return ["instructions"];

  // Tests that pin CI, packaging and the image run everything they describe.
  if (
    /^test\/(?:workflows|ci-impact|build|release(?:-git)?|(?:docker-)?distribution|artifact-handoff|backend-supervisor|devcontainer[^/]*)\.test\./.test(
      path,
    )
  )
    return suites;
  if (
    /^test\/fixtures\/(?:carbon-tables|renderer-replay|navigation-icons|system-manager|automation-transcript)/.test(
      path,
    )
  )
    return ["check", "browser"];
  if (/^test\/[^/]+\.e2e\.ts$/.test(path)) return ["check", "browser"];
  if (/^test\/[^/]+\.test\.[cm]?[jt]sx?$/.test(path)) return ["check"];
  if (/^scripts\/dev(?:-backend|-ports)?\.mjs$/.test(path)) return ["check", "browser"];
  // The interface is covered by the browser journeys; the image only serves its bundle.
  if (
    /^src\/renderer\//.test(path) &&
    /\.(?:[cm]?[jt]sx?|css|scss|html|png|svg|woff2?)$/.test(path)
  )
    return ["check", "browser"];
  // Backend code, build inputs, packaging, CI and unknown owners validate the shipped image too.
  return suites;
}

export function classify(paths) {
  const selected = new Set(paths?.length ? paths.flatMap(forPath) : suites);
  if (selected.has("check")) selected.delete("instructions"); // npm run check includes it
  return order.filter((suite) => selected.has(suite));
}

export function selectedJobs(plan) {
  return jobs.filter((job) => {
    if (job === "check") return plan.includes("instructions") || plan.includes("check");
    // Burn-in of changed unit tests; a fast no-op when no test file changed.
    if (job === "burn-in") return plan.includes("check");
    // The image is built from the payload, so the two jobs are selected together.
    if (job === "payload") return plan.includes("docker");
    return plan.includes(job);
  });
}

export function changedPaths(event, cwd) {
  const pr = event.pull_request;
  const base = pr ? pr.base.sha : event.before;
  const head = pr ? pr.head.sha : event.after;
  if (
    ![base, head].every(
      (sha) => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) && !/^0+$/.test(sha),
    )
  )
    return null;
  try {
    // Represent a rename as delete + add. NUL delimiters preserve arbitrary Git names.
    const result = execFileSync(
      "git",
      [
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        pr ? `${base}...${head}` : base,
        ...(pr ? [] : [head]),
        "--",
      ],
      { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    );
    return result.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

export function checkGate(plan, needs) {
  if (needs.impact?.result !== "success") throw Error("Impact classification did not succeed");
  const required = selectedJobs(plan);
  for (const job of jobs) {
    const expected = required.includes(job) ? "success" : "skipped";
    if (needs[job]?.result !== expected)
      throw Error(`${job} expected ${expected}, got ${needs[job]?.result}`);
  }
}

function summary(paths, plan) {
  const displayPath = (s) =>
    JSON.stringify(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const list = paths
    ?.map(
      (p) => `${displayPath(p)} → ${forPath(p) === suites ? "full matrix" : forPath(p).join(", ")}`,
    )
    .join("\n");
  return [
    "## CI impact",
    "",
    `Selected: ${plan.join(", ")}`,
    "",
    `Skipped: ${order.filter((s) => !plan.includes(s)).join(", ") || "none"}`,
    "",
    "<details><summary>Changed paths and routing</summary><pre>",
    list || "Empty or unavailable diff; full matrix selected.",
    "</pre></details>",
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = changedPaths(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")));
  const plan = classify(paths);
  if (process.argv[2] === "gate") {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(paths, plan));
    const needs = JSON.parse(process.env.CI_NEEDS);
    if (JSON.stringify(plan) !== needs.impact.outputs.plan) throw Error("CI plan mismatch");
    checkGate(plan, needs);
  } else {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `plan=${JSON.stringify(plan)}\njobs=${JSON.stringify(selectedJobs(plan))}\n`,
    );
  }
}
