import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  changedPaths,
  checkGate,
  classify,
  failedJobs,
  fetchFailures,
  formatFailures,
  selectedJobs,
} from "../scripts/ci-impact.mjs";

const full = classify(null);
it.each([
  ["docs/runbooks/setup.md", ["instructions"]],
  ["knowledge/reference/capabilities/runtime.md", ["instructions"]],
  ["knowledge/index.json", ["instructions"]],
  ["architecture/structurizr/workspace.dsl", ["instructions"]],
  ["docs/review/after.png", ["instructions"]],
  ["src/renderer/Page.tsx", ["check", "browser"]],
  ["test/core-reconnect.test.ts", ["check"]],
  [
    "src/application/rag-model.ts",
    [
      "check",
      "package",
      "clean-install",
      "payload-smoke",
      "clean-payload",
      "mac-package",
      "mac-payload",
    ],
  ],
  [
    "src/gateway/registration.ts",
    [
      "check",
      "browser",
      "setup",
      "shell",
      "managed",
      "clean-setup",
      "update",
      "clean-update",
      "clean-uninstall",
      "mac-setup",
      "mac-shell",
      "mac-update",
      "mac-uninstall",
    ],
  ],
  ["src/management/update.ts", ["check", "update", "clean-update", "mac-update"]],
  ["test/update-installed.e2e.ts", ["check", "update", "clean-update", "mac-update"]],
  ["scripts/test-uninstall.mjs", ["check", "clean-uninstall", "mac-uninstall"]],
  ["test/clean-install/uninstall.mjs", ["check", "clean-uninstall"]],
  ["test/clean-install/install-managed.mjs", ["check", "managed"]],
  ["package-lock.json", full],
  [".github/workflows/ci.yml", full],
  ["scripts/ci-impact.mjs", full],
  ["future/unknown.md", full],
  ["packaging/icon.png", full],
])("routes %s", (path, expected) => expect(classify([path])).toEqual(expected));

it("unions different owners and defaults missing or empty changes to full", () => {
  expect(classify(["README.md", "src/renderer/A.tsx", "src/management/update.ts"])).toEqual([
    "check",
    "browser",
    "update",
    "clean-update",
    "mac-update",
  ]);
  expect(selectedJobs(classify(["src/management/update.ts"]))).toEqual([
    "check",
    "payload",
    "payload-acceptance",
    "update",
    "mac",
  ]);
  expect(selectedJobs(classify(["test/clean-install/uninstall.mjs"]))).toEqual([
    "check",
    "payload",
    "uninstall",
  ]);
  expect(selectedJobs(classify(["test/clean-install/install-managed.mjs"]))).toEqual([
    "check",
    "payload",
    "payload-clean-install",
  ]);
  expect(selectedJobs(full)).toEqual([
    "check",
    "browser",
    "package",
    "clean-install",
    "payload",
    "payload-acceptance",
    "payload-clean-install",
    "update",
    "uninstall",
    "mac",
  ]);
  expect(classify([])).toEqual(full);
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
    selectedJobs(full).map((key) => [key, { result: key === "check" ? "success" : "skipped" }]),
  );
  needs.impact = { result: "success" };
  expect(() => checkGate(plan, needs)).not.toThrow();
  for (const result of ["failure", "cancelled", "skipped", undefined])
    expect(() => checkGate(plan, { ...needs, check: { result } })).toThrow();
  expect(() => checkGate(plan, { ...needs, impact: { result: "failure" } })).toThrow();
});

describe("failure report for the CI passed gate", () => {
  const payload = {
    jobs: [
      { name: "Linux / Node 24", conclusion: "success", steps: [] },
      {
        name: "mac / Native browser journeys",
        conclusion: "failure",
        html_url: "https://github.com/o/r/actions/runs/1/job/2",
        steps: [
          { name: "Set up job", conclusion: "success" },
          { name: "npm run test:browser", conclusion: "failure" },
        ],
      },
      { name: "Skipped job", conclusion: "skipped" },
    ],
  };

  it("names each failed job and its first failed step", () => {
    expect(failedJobs(payload)).toEqual([
      {
        name: "mac / Native browser journeys",
        url: "https://github.com/o/r/actions/runs/1/job/2",
        step: "npm run test:browser",
      },
    ]);
    const text = formatFailures(failedJobs(payload));
    expect(text).toContain("mac / Native browser journeys");
    expect(text).toContain("npm run test:browser");
    expect(formatFailures([])).toBe("");
    expect(failedJobs({})).toEqual([]);
  });

  it("escapes job and step names before they reach the step summary", () => {
    const text = formatFailures([{ name: "<img src=x>", url: "", step: "a & b" }]);
    expect(text).not.toContain("<img");
    expect(text).toContain("&lt;img src=x&gt;");
    expect(text).toContain("a &amp; b");
  });

  it("fetches best effort and never throws or reports without a token", async () => {
    const env = { GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "42", GITHUB_TOKEN: "t" };
    const request = vi.fn(async () => ({ ok: true, json: async () => payload }));
    expect(await fetchFailures(env, request)).toHaveLength(1);
    expect(request.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/o/r/actions/runs/42/jobs?per_page=100&filter=latest",
    );
    expect(await fetchFailures({ ...env, GITHUB_TOKEN: "" }, request)).toEqual([]);
    expect(await fetchFailures({ ...env, GITHUB_REPOSITORY: "o/r/../x" }, request)).toEqual([]);
    expect(await fetchFailures({ ...env, GITHUB_RUN_ID: "1; rm" }, request)).toEqual([]);
    expect(await fetchFailures(env, async () => ({ ok: false }))).toEqual([]);
    expect(
      await fetchFailures(env, async () => {
        throw new Error("offline");
      }),
    ).toEqual([]);
  });
});
