import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { changedPaths, checkGate, classify, selectedJobs } from "../scripts/ci-impact.mjs";

const everything = classify(null);
// Linux unit checks, browser journeys and the image: the gate for code that cannot affect
// operating-system behavior.
const full = ["check", "browser", "docker"];
it("selects every suite when nothing narrower applies", () => {
  expect(everything).toEqual([...full, "platform"]);
});

it.each([
  ["docs/runbooks/setup.md", ["instructions"]],
  ["COMPATIBILITY.md", ["check"]],
  ["knowledge/reference/capabilities/runtime.md", ["instructions"]],
  ["knowledge/index.json", ["instructions"]],
  ["architecture/structurizr/workspace.dsl", ["instructions"]],
  ["docs/review/after.png", ["instructions"]],
  ["src/renderer/Page.tsx", ["check", "browser"]],
  ["test/browser-workflow.e2e.ts", ["check", "browser"]],
  ["test/fixtures/renderer-replay.json", ["check", "browser"]],
  ["scripts/dev.mjs", ["check", "browser"]],
  ["test/core-reconnect.test.ts", ["check"]],
  // Backend code ships inside the image, so it is validated there too.
  ["src/application/rag-model.ts", full],
  ["src/gateway/container.ts", full],
  ["src/gateway/registration.ts", full],
  // The writer lock, its TLA+ model and the model runner recheck the model.
  ["src/platform/private-state.ts", [...everything, "tla"]],
  // Operating-system behavior runs the adapter contract on every supported operating system.
  ["src/platform/host-darwin.ts", everything],
  ["src/platform/pty.ts", everything],
  ["native/posix/code60-pty.c", everything],
  ["src/shell/main.ts", everything],
  ["scripts/build-native.mjs", everything],
  ["native/windows/code60-host.cpp", everything],
  ["scripts/check-platform-seam.mjs", everything],
  ["test/support/host-contract.ts", everything],
  ["test/host-platform.test.ts", everything],
  ["test/platform-seam-baseline.json", everything],
  ["architecture/tla/WriterLock.tla", ["tla"]],
  ["architecture/tla/WriterLock_fix.cfg", ["tla"]],
  ["scripts/tla.mjs", ["check", "tla"]],
  ["src/platform/private-state-race.test.ts", everything],
  ["src/management/cli.ts", full],
  // Tests that pin CI, packaging and the image run what they describe.
  ["test/workflows.test.mjs", everything],
  ["test/ci-impact.test.mjs", everything],
  ["test/docker-distribution.test.mjs", full],
  ["test/distribution.test.mjs", full],
  // Build inputs, packaging, CI and unknown owners default to everything.
  ["docker/Dockerfile", full],
  ["docker/README.md", full],
  ["scripts/package-docker.mjs", full],
  ["scripts/test-docker.mjs", full],
  ["package-lock.json", everything],
  [".github/workflows/ci.yml", everything],
  ["scripts/ci-impact.mjs", everything],
  ["future/unknown.md", everything],
  ["packaging/icon.png", everything],
])("routes %s", (path, expected) => expect(classify([path])).toEqual(expected));

it("leaves Linux only for the platform suite, and only when a change can affect the OS seam", () => {
  for (const suite of full) expect(suite).not.toMatch(/mac|package|install|setup|update|shell/);
  expect(selectedJobs(full)).toEqual([
    "check",
    "coverage",
    "burn-in",
    "browser",
    "payload",
    "docker",
  ]);
  expect(selectedJobs(everything)).toEqual([
    "check",
    "coverage",
    "burn-in",
    "browser",
    "payload",
    "docker",
    "platform",
  ]);
  for (const path of ["src/application/controller.ts", "src/core/run.ts", "src/gateway/server.ts"])
    expect(selectedJobs(classify([path]))).not.toContain("platform");
});

it("burns in changed tests on the pull request, not again in the merge queue", () => {
  for (const eventName of ["pull_request", "push", "schedule", "workflow_dispatch", undefined])
    expect(selectedJobs(full, eventName)).toContain("burn-in");
  expect(selectedJobs(full, "merge_group")).toEqual([
    "check",
    "coverage",
    "browser",
    "payload",
    "docker",
  ]);
  expect(selectedJobs(classify(["README.md"]), "merge_group")).toEqual(["check"]);
  // The gate holds the queue to the same selection: a skipped burn-in passes, a run one does not.
  const needs = Object.fromEntries(
    [...selectedJobs(everything), "tla"].map((key) => [
      key,
      { result: ["burn-in", "platform", "tla"].includes(key) ? "skipped" : "success" },
    ]),
  );
  needs.impact = { result: "success" };
  expect(() => checkGate(full, needs, "merge_group")).not.toThrow();
  for (const result of ["failure", "cancelled", "skipped", undefined])
    expect(() => checkGate(full, { ...needs, coverage: { result } }, "merge_group")).toThrow(
      /coverage expected success/,
    );
  expect(() => checkGate(full, needs, "pull_request")).toThrow(/burn-in expected success/);
  expect(() =>
    checkGate(full, { ...needs, "burn-in": { result: "success" } }, "merge_group"),
  ).toThrow(/burn-in expected skipped/);
});

it("unions different owners and defaults missing or empty changes to full", () => {
  expect(classify(["README.md", "src/renderer/A.tsx", "test/core-reconnect.test.ts"])).toEqual([
    "check",
    "browser",
  ]);
  expect(classify(["README.md", "src/renderer/A.tsx", "src/management/cli.ts"])).toEqual(full);
  expect(selectedJobs(classify(["README.md"]))).toEqual(["check"]);
  expect(selectedJobs(classify(["src/renderer/A.tsx"]))).toEqual([
    "check",
    "coverage",
    "burn-in",
    "browser",
  ]);
  // The image is built from the payload, so both jobs are selected together.
  expect(selectedJobs(classify(["src/gateway/container.ts"]))).toEqual([
    "check",
    "coverage",
    "burn-in",
    "browser",
    "payload",
    "docker",
  ]);
  expect(classify([])).toEqual(everything);
  // The lock model is path-triggered only and runs without the other suites.
  expect(selectedJobs(classify(["architecture/tla/WriterLock.tla"]))).toEqual(["tla"]);
  expect(selectedJobs(classify(["README.md", "architecture/tla/WriterLock.tla"]))).toEqual([
    "check",
    "tla",
  ]);
  expect(selectedJobs(classify(["src/platform/private-state.ts"]))).toEqual([
    "check",
    "coverage",
    "burn-in",
    "browser",
    "payload",
    "docker",
    "platform",
    "tla",
  ]);
});

it("reads both sides of renames, deletions and the correct event range", () => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-impact-"));
  // A name Git would quote without -z. Windows forbids a newline in a file name, so it gets a
  // non-ASCII name there, which Git quotes too.
  const renamed = process.platform === "win32" ? "newé name" : "new\nname";
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  try {
    git("init", "-b", "base");
    writeFileSync(join(cwd, "old"), "old");
    writeFileSync(join(cwd, "gone"), "gone");
    git("add", ".");
    git("commit", "-m", "base");
    const common = git("rev-parse", "HEAD");
    git("switch", "-c", "feature");
    renameSync(join(cwd, "old"), join(cwd, renamed));
    git("rm", "gone");
    git("add", ".");
    git("commit", "-m", "feature");
    const head = git("rev-parse", "HEAD");
    git("switch", "base");
    writeFileSync(join(cwd, "only-on-base"), "base");
    git("add", ".");
    git("commit", "-m", "advance");
    const base = git("rev-parse", "HEAD");
    const expected = ["gone", renamed, "old"];
    expect(
      changedPaths({ pull_request: { base: { sha: base }, head: { sha: head } } }, cwd),
    ).toEqual(expected);
    expect(changedPaths({ before: common, after: head }, cwd)).toEqual(expected);
    expect(changedPaths({ before: base, after: head }, cwd)).toContain("only-on-base");
    // A merge queue entry diffs its queue branch against the base it was built on, so it routes
    // by what it adds to main instead of falling back to every suite.
    expect(changedPaths({ merge_group: { base_sha: common, head_sha: head } }, cwd)).toEqual(
      expected,
    );
    expect(
      changedPaths({ merge_group: { base_sha: "0".repeat(40), head_sha: head } }, cwd),
    ).toBeNull();
    expect(changedPaths({ merge_group: {} }, cwd)).toBeNull();
    expect(changedPaths({ before: "0".repeat(40), after: head }, cwd)).toBeNull();
    expect(changedPaths({ before: "f".repeat(40), after: head }, cwd)).toBeNull();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("accepts only expected skips and successful required jobs", () => {
  const plan = classify(["README.md"]);
  const needs = Object.fromEntries(
    [...selectedJobs(everything), "tla"].map((key) => [
      key,
      { result: key === "check" ? "success" : "skipped" },
    ]),
  );
  needs.impact = { result: "success" };
  expect(() => checkGate(plan, needs)).not.toThrow();
  // A selected lock model must succeed; an unselected one must be skipped.
  const modelPlan = classify(["architecture/tla/WriterLock.tla"]);
  const modelNeeds = { ...needs, check: { result: "skipped" }, tla: { result: "success" } };
  expect(() => checkGate(modelPlan, modelNeeds)).not.toThrow();
  expect(() => checkGate(modelPlan, { ...modelNeeds, tla: { result: "failure" } })).toThrow();
  expect(() => checkGate(plan, { ...needs, tla: { result: "success" } })).toThrow();
  for (const result of ["failure", "cancelled", "skipped", undefined])
    expect(() => checkGate(plan, { ...needs, check: { result } })).toThrow();
  expect(() => checkGate(plan, { ...needs, impact: { result: "failure" } })).toThrow();
});
