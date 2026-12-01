import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { changedPaths, checkGate, classify, selectedJobs } from "../scripts/ci-impact.mjs";

const full = classify(null);
it("selects every suite when nothing narrower applies", () => {
  expect(full).toEqual(["check", "browser", "docker"]);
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
  ["src/platform/private-state.ts", [...full, "tla"]],
  ["architecture/tla/WriterLock.tla", ["tla"]],
  ["architecture/tla/WriterLock_fix.cfg", ["tla"]],
  ["scripts/tla.mjs", ["check", "tla"]],
  ["src/platform/private-state-race.test.ts", full],
  ["src/management/update.ts", full],
  // Tests that pin CI, packaging and the image run what they describe.
  ["test/workflows.test.mjs", full],
  ["test/docker-distribution.test.mjs", full],
  ["test/distribution.test.mjs", full],
  // Build inputs, packaging, CI and unknown owners default to everything.
  ["docker/Dockerfile", full],
  ["docker/README.md", full],
  ["scripts/package-docker.mjs", full],
  ["scripts/test-docker.mjs", full],
  ["package-lock.json", full],
  [".github/workflows/ci.yml", full],
  ["scripts/ci-impact.mjs", full],
  ["future/unknown.md", full],
  ["packaging/icon.png", full],
])("routes %s", (path, expected) => expect(classify([path])).toEqual(expected));

it("never selects a native or macOS suite", () => {
  for (const suite of full) expect(suite).not.toMatch(/mac|package|install|setup|update|shell/);
  expect(selectedJobs(full)).toEqual(["check", "burn-in", "browser", "payload", "docker"]);
});

it("unions different owners and defaults missing or empty changes to full", () => {
  expect(classify(["README.md", "src/renderer/A.tsx", "test/core-reconnect.test.ts"])).toEqual([
    "check",
    "browser",
  ]);
  expect(classify(["README.md", "src/renderer/A.tsx", "src/management/update.ts"])).toEqual(full);
  expect(selectedJobs(classify(["README.md"]))).toEqual(["check"]);
  expect(selectedJobs(classify(["src/renderer/A.tsx"]))).toEqual(["check", "burn-in", "browser"]);
  // The image is built from the payload, so both jobs are selected together.
  expect(selectedJobs(classify(["src/gateway/container.ts"]))).toEqual([
    "check",
    "burn-in",
    "browser",
    "payload",
    "docker",
  ]);
  expect(classify([])).toEqual(full);
  // The lock model is path-triggered only and runs without the other suites.
  expect(selectedJobs(classify(["architecture/tla/WriterLock.tla"]))).toEqual(["tla"]);
  expect(selectedJobs(classify(["README.md", "architecture/tla/WriterLock.tla"]))).toEqual([
    "check",
    "tla",
  ]);
  expect(selectedJobs(classify(["src/platform/private-state.ts"]))).toEqual([
    "check",
    "burn-in",
    "browser",
    "payload",
    "docker",
    "tla",
  ]);
});

it("reads both sides of renames, deletions and the correct event range", () => {
  const cwd = mkdtempSync(join(tmpdir(), "ci-impact-"));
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
    renameSync(join(cwd, "old"), join(cwd, "new\nname"));
    git("rm", "gone");
    git("add", ".");
    git("commit", "-m", "feature");
    const head = git("rev-parse", "HEAD");
    git("switch", "base");
    writeFileSync(join(cwd, "only-on-base"), "base");
    git("add", ".");
    git("commit", "-m", "advance");
    const base = git("rev-parse", "HEAD");
    const expected = ["gone", "new\nname", "old"];
    expect(
      changedPaths({ pull_request: { base: { sha: base }, head: { sha: head } } }, cwd),
    ).toEqual(expected);
    expect(changedPaths({ before: common, after: head }, cwd)).toEqual(expected);
    expect(changedPaths({ before: base, after: head }, cwd)).toContain("only-on-base");
    expect(changedPaths({ before: "0".repeat(40), after: head }, cwd)).toBeNull();
    expect(changedPaths({ before: "f".repeat(40), after: head }, cwd)).toBeNull();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("accepts only expected skips and successful required jobs", () => {
  const plan = classify(["README.md"]);
  const needs = Object.fromEntries(
    [...selectedJobs(full), "tla"].map((key) => [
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
