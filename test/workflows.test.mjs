import { readFileSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ci = parse(await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
const release = parse(
  await readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"),
);
const protection = JSON.parse(
  await readFile(new URL("../.github/rulesets/protected-branches.json", import.meta.url), "utf8"),
);
const nextReleaseProtection = JSON.parse(
  await readFile(
    new URL("../.github/rulesets/next-release-branches.json", import.meta.url),
    "utf8",
  ),
);
const action = async (name) =>
  parse(await readFile(new URL(`../.github/actions/${name}/action.yml`, import.meta.url), "utf8"));
const payloadAction = await action("linux-payload");
const imageAction = await action("docker-image-acceptance");
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
describe("branch protection policy", () => {
  it("actively protects the default, main, and dev branches without bypasses or exclusions", () => {
    expect(protection.target).toBe("branch");
    expect(protection.enforcement).toBe("active");
    expect(protection.bypass_actors).toEqual([]);
    expect(protection.conditions).toEqual({
      ref_name: {
        include: ["~DEFAULT_BRANCH", "refs/heads/main", "refs/heads/dev"],
        exclude: [],
      },
    });
  });

  it("requires PRs without a second approver, resolved discussions, and prevents destructive branch updates", () => {
    expect(protection.rules.map((rule) => rule.type).sort()).toEqual([
      "deletion",
      "merge_queue",
      "non_fast_forward",
      "pull_request",
      "required_status_checks",
    ]);
    const pullRequest = protection.rules.find((rule) => rule.type === "pull_request");
    expect(pullRequest.parameters).toMatchObject({
      required_approving_review_count: 0,
      dismiss_stale_reviews_on_push: true,
      required_review_thread_resolution: true,
    });
  });

  it("merges through a squash merge queue that builds all-green groups of up to five", () => {
    const queue = protection.rules.find((rule) => rule.type === "merge_queue");
    expect(queue.parameters).toEqual({
      merge_method: "SQUASH",
      grouping_strategy: "ALLGREEN",
      max_entries_to_build: 5,
      min_entries_to_merge: 1,
      max_entries_to_merge: 5,
      min_entries_to_merge_wait_minutes: 0,
      check_response_timeout_minutes: 60,
    });
  });

  it("requires the real aggregate CI check from GitHub Actions on an up-to-date branch", () => {
    const checks = protection.rules.find((rule) => rule.type === "required_status_checks");
    expect(checks.parameters).toEqual({
      strict_required_status_checks_policy: true,
      do_not_enforce_on_create: false,
      required_status_checks: [{ context: ci.jobs.passed.name, integration_id: 15368 }],
    });
    // Every PR must emit the required check, including documentation-only PRs.
    expect(ci.on.pull_request).toBeNull();
    // Main seeds the shared download cache when either key input changes.
    expect(ci.on.push).toEqual({
      branches: ["main"],
      paths: ["package.json", "package-lock.json"],
    });
    expect(ci.on.schedule).toHaveLength(1);
    // A merge queue builds a temporary merge-group commit and needs the same aggregate check there.
    expect(ci.on).toHaveProperty("merge_group", null);
    expect(ci.on).toHaveProperty("workflow_dispatch", null);
    expect(ci.jobs.passed.if).toBe("always()");
    expect(ci.jobs.passed.needs).toEqual([
      "impact",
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
});

// Long-lived next/** branches hold the next minor or major release so hotfixes on main stay
// unblocked (KB-OPS-016). They need CI and pull requests but no queue, and must accept merge
// commits from main so repeated syncs do not replay the same conflicts.
describe("next release branch protection policy", () => {
  it("protects only next/** branches, without bypasses", () => {
    expect(nextReleaseProtection.target).toBe("branch");
    expect(nextReleaseProtection.enforcement).toBe("active");
    expect(nextReleaseProtection.bypass_actors).toEqual([]);
    expect(nextReleaseProtection.conditions).toEqual({
      ref_name: { include: ["refs/heads/next/**"], exclude: [] },
    });
  });

  it("requires PRs and CI, blocks force pushes, and allows sync merge commits", () => {
    expect(nextReleaseProtection.rules.map((rule) => rule.type).sort()).toEqual([
      "non_fast_forward",
      "pull_request",
      "required_status_checks",
    ]);
    const pullRequest = nextReleaseProtection.rules.find((rule) => rule.type === "pull_request");
    expect(pullRequest.parameters).toMatchObject({
      required_approving_review_count: 0,
      required_review_thread_resolution: true,
      allowed_merge_methods: ["merge", "squash"],
    });
    const checks = nextReleaseProtection.rules.find(
      (rule) => rule.type === "required_status_checks",
    );
    expect(checks.parameters.required_status_checks).toEqual([
      { context: ci.jobs.passed.name, integration_id: 15368 },
    ]);
  });
});

// Code60 ships only as a Docker image: the gate is Linux and ends in image acceptance. The one
// job that leaves Linux is the platform contract layer.
describe("Docker-only validation", () => {
  const exec = "npm run devcontainer -- exec ";
  const verifyArtifact = "npm run verify:artifact -- release/payloads/linux-x64.json";
  const imageTest = "npm run test:docker -- release/payloads/linux-x64.json";
  const workflows = [
    ["ci", ci],
    ["release", release],
  ];
  const position = (job, command) => job.steps.findIndex((step) => step.run === command);

  it("keeps Linux jobs, one bounded platform contract job and no native distribution acceptance", async () => {
    expect(Object.keys(ci.jobs)).toEqual([
      "impact",
      "check",
      "coverage",
      "burn-in",
      "browser",
      "payload",
      "docker",
      "platform",
      "tla",
      "quarantine",
      "passed",
    ]);
    expect(Object.keys(release.jobs)).toEqual(["preflight", "validate", "payload", "docker"]);
    for (const [, workflow] of workflows) {
      for (const [name, job] of Object.entries(workflow.jobs))
        if (name !== "platform") expect(job["runs-on"]).toBe("ubuntu-24.04");
      const { platform: _platform, ...linuxJobs } = workflow.jobs;
      expect(JSON.stringify(linuxJobs)).not.toContain("macos");
      const text = JSON.stringify(workflow);
      for (const forbidden of [
        "native-tests",
        "test:setup",
        "test:update",
        "test:uninstall",
        "test:installation",
        "test:packaged",
        "package:app",
        "package:bootstrap",
        "npm publish",
        "electron",
      ])
        expect(text).not.toContain(forbidden);
    }
    // The platform layer runs the platform module and the adapter contract: plain Node, no
    // packaging, no Electron, and its timeout is the layer's ten-minute budget.
    const platform = ci.jobs.platform;
    expect(platform["runs-on"]).toBe("${{ matrix.os }}");
    expect(platform.strategy).toEqual({
      "fail-fast": false,
      matrix: { os: ["ubuntu-24.04", "macos-15", "windows-2025"] },
    });
    expect(platform.defaults).toEqual({ run: { shell: "bash" } });
    expect(platform["timeout-minutes"]).toBe(10);
    expect(platform.if).toBe("contains(fromJSON(needs.impact.outputs.jobs), 'platform')");
    expect(
      platform.steps.filter((step) => step.run).map((step) => [step.if ?? null, step.run]),
    ).toEqual([
      // Windows is a supported host in the manifest, so every runner installs the same way.
      [null, "ONNXRUNTIME_NODE_INSTALL=skip npm ci"],
      // Every operating system with an adapter runs the whole platform module, Windows included.
      [null, "npm run test:platform"],
    ]);
    expect(release.jobs).not.toHaveProperty("platform");
    // Droid reviews were removed: the Factory subscription lapsed and the checks only failed.
    for (const removed of [
      "native-tests.yml",
      "native-validation.yml",
      "droid-review.yml",
      "droid.yml",
    ])
      await expect(
        access(new URL(`../.github/workflows/${removed}`, import.meta.url)),
      ).rejects.toThrow();
  });

  it("builds, proves and hands off the Linux payload in one shared action", () => {
    const steps = payloadAction.runs.steps;
    expect(payloadAction.runs.using).toBe("composite");
    const order = [
      "ONNXRUNTIME_NODE_INSTALL=skip npm ci",
      "npm run devcontainer -- up",
      `${exec}npm ci`,
      `${exec}npm run prepare:models`,
      `${exec}npm run package:payload`,
      `${exec}npm run test:payload`,
      // Real-model ranking and worker behavior stay merge-gating without npm package acceptance.
      `${exec}node scripts/test-rag-model.mjs`,
      "npm run devcontainer -- down",
    ].map((command) => steps.findIndex((step) => step.run === command));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(steps[order.at(-1)].if).toBe("always()");
    for (const step of steps.filter((entry) => entry.run)) expect(step.shell).toBe("bash");
    // Smoke evidence is retained even when acceptance fails and the handoff is skipped.
    const evidence = steps.find((step) => step.with?.path === "test-results/payload/");
    expect(evidence.if).toBe("always()");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub Actions expression
    expect(evidence.with.name).toBe("${{ inputs.evidence-name }}");
    expect(steps.indexOf(evidence)).toBeGreaterThan(order.at(-1));
    const upload = steps.find((step) => step.with?.name === "code60-linux-payload");
    expect(upload.if).toBeUndefined();
    expect(upload.with).toMatchObject({
      path: "release/payloads/",
      "if-no-files-found": "error",
    });
    expect(steps.at(-1)).toBe(upload);
  });

  it("verifies the payload artifact before accepting the image in one shared action", () => {
    const steps = imageAction.runs.steps;
    expect(imageAction.runs.using).toBe("composite");
    expect(steps[0].name).toBe("Prepare isolated runner Docker engine");
    const download = steps.findIndex((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(steps[download].with).toEqual({
      name: "code60-linux-payload",
      path: "release/payloads/",
    });
    const verify = steps.findIndex((step) => step.run === verifyArtifact);
    const run = steps.findIndex((step) => step.run === imageTest);
    expect(download).toBeLessThan(verify);
    expect(verify).toBeLessThan(run);
    const evidence = steps.at(-1);
    expect(evidence.if).toBe("always()");
    expect(evidence.with.path).toContain("test-results/artifact-handoff/");
    expect(evidence.with.path).toContain("test-results/docker/");
  });

  it.each([
    ["ci", ci, "payload-acceptance-evidence", "docker-acceptance-evidence", 7],
    [
      "release",
      release,
      "release-linux-acceptance-evidence",
      "release-docker-acceptance-evidence",
      14,
    ],
  ])(
    "shares payload and image acceptance instead of repeating it (%s)",
    (_name, workflow, payloadEvidence, imageEvidence, days) => {
      const { payload, docker } = workflow.jobs;
      expect(payload.env).toEqual({ COMPOSE_BAKE: "false" });
      expect(payload["timeout-minutes"]).toBe(20);
      expect(docker["timeout-minutes"]).toBe(25);
      expect([docker.needs].flat()).toContain("payload");
      for (const [job, uses, evidence] of [
        [payload, "./.github/actions/linux-payload", payloadEvidence],
        [docker, "./.github/actions/docker-image-acceptance", imageEvidence],
      ]) {
        // Checkout and Node setup stay with the caller; everything else is the shared action.
        expect(job.steps.map((step) => step.uses.replace(/@.*/, ""))).toEqual([
          "actions/checkout",
          "actions/setup-node",
          uses,
        ]);
        expect(job.steps[0].with["persist-credentials"]).toBe(false);
        expect(job.steps.at(-1).with).toEqual({
          "evidence-name": evidence,
          "retention-days": days,
        });
      }
      expect(docker.steps[0].with.ref).toBe(payload.steps[0].with.ref);
    },
  );

  it("uses Node 24, runs the real browser journeys and gates on the aggregate check", () => {
    for (const name of ["check", "coverage", "browser", "payload", "docker", "tla"])
      expect(
        ci.jobs[name].steps.some(
          (step) =>
            step.uses?.startsWith("actions/setup-node") && step.with["node-version"] === "24",
        ),
      ).toBe(true);
    const shards = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(ci.jobs.browser.strategy).toEqual({ "fail-fast": false, matrix: { shard: shards } });
    const journeys = ci.jobs.browser.steps.find(
      (step) =>
        step.run ===
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub Actions expression
        "npx --no-install playwright test --fully-parallel --shard=${{ matrix.shard }}/9",
    );
    const weights = journeys.env.PWTEST_SHARD_WEIGHTS.split(":").map(Number);
    expect(weights).toHaveLength(shards.length);
    expect(weights.every((weight) => Number.isInteger(weight) && weight > 0)).toBe(true);
    expect(packageJson.scripts["test:browser"]).toBe("npm run build && playwright test");
    const steps = ci.jobs.browser.steps;
    const preparation = steps[steps.indexOf(journeys) - 1];
    expect(steps[steps.indexOf(preparation) - 1].run).toBe("ONNXRUNTIME_NODE_INSTALL=skip npm ci");
    expect(preparation.shell).toBe("bash");
    expect(preparation.run.trim().split("\n").slice(-6)).toEqual([
      "(npm run prepare:models && npm run build) &",
      "build=$!",
      "result=0",
      "npx --no-install playwright install --with-deps --only-shell chromium || result=$?",
      'wait "$build" || result=$?',
      'exit "$result"',
    ]);
    // Every shard keeps its own results, under names the weekly flake report still collects.
    const artifacts = ci.jobs.browser.steps
      .filter((step) => step.uses?.startsWith("actions/upload-artifact@"))
      .map((step) => step.with.name);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub Actions expression
    for (const name of artifacts) expect(name).toContain("${{ matrix.shard }}");
    expect(artifacts.filter((name) => name.startsWith("reports-"))).toHaveLength(1);
    expect(ci.jobs.docker.needs).toEqual(["impact", "payload"]);
    // The lock model needs no install: its runner uses Node built-ins and the runner's Java.
    expect(ci.jobs.tla.steps.map((step) => step.run).filter(Boolean)).toEqual([
      "npm run tla:check",
    ]);
    expect(packageJson.scripts["tla:check"]).toBe("node scripts/tla.mjs check");
    const passedStep = ci.jobs.passed.steps.at(-1);
    expect(passedStep.env.CI_NEEDS).toContain("toJSON(needs)");
    expect(passedStep.run).toBe("node scripts/ci-impact.mjs gate");
    for (const job of ["check", "coverage", "browser", "payload", "docker", "tla"])
      expect(ci.jobs[job].if).toBe(`contains(fromJSON(needs.impact.outputs.jobs), '${job}')`);
  });

  it("shares the npm cache only between jobs that install packages", () => {
    expect(ci.env.npm_config_prefer_offline).toBe("true");
    const setup = (job) =>
      job.steps.find((step) => step.uses?.startsWith("actions/setup-node@")).with;
    for (const job of ["check", "coverage", "browser", "payload", "platform", "burn-in"]) {
      expect(setup(ci.jobs[job]).cache).toBe("npm");
      expect(setup(ci.jobs[job])["cache-dependency-path"].trim().split("\n")).toEqual(
        ci.on.push.paths,
      );
    }
    expect(setup(ci.jobs.quarantine).cache).toBeUndefined();
    expect(setup(ci.jobs.quarantine)["package-manager-cache"]).toBe(false);
  });

  it("runs the entire check chain and gates the merged coverage of every unit shard", () => {
    const { check, coverage } = ci.jobs;
    expect(check.strategy["fail-fast"]).toBe(false);
    expect(check.strategy.matrix.shard).toContain("&& '[1,2,3,4,5]' || '[1]'");
    expect(packageJson.scripts.check).toBe(
      `${packageJson.scripts["check:precommit"]} && npm run test:coverage`,
    );
    expect(check.steps.find((step) => step.run === "npm run check:precommit").if).toContain(
      "matrix.shard == 1",
    );
    const unit = check.steps.find((step) => step.run?.includes("vitest run"));
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub Actions expression
    expect(unit.env.CODE60_UNIT_SHARD).toBe("${{ matrix.shard }}");
    expect(unit.run.trim()).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub Actions expression
      "npm run pretest:coverage\nnpx --no-install vitest run --coverage --shard=${{ matrix.shard }}/5",
    );
    expect(
      check.steps.find((step) => step.with?.path === "test-results/blobs/").with[
        "if-no-files-found"
      ],
    ).toBe("error");
    expect(coverage.needs).toEqual(["impact", "check"]);
    expect(coverage.steps[0].with["fetch-depth"]).toBe(0);
    expect(
      coverage.steps.find((step) => step.uses?.startsWith("actions/download-artifact@")).with,
    ).toMatchObject({
      pattern: "unit-blob-*",
      "merge-multiple": true,
      path: "test-results/blobs/",
    });
    expect(
      coverage.steps
        .find((step) => step.run?.includes("--mergeReports"))
        .run.trim()
        .split("\n"),
    ).toEqual([
      'for i in 1 2 3 4 5; do test -s "test-results/blobs/unit-$i.json"; done',
      "npx --no-install vitest --mergeReports=test-results/blobs --coverage",
      "npm run check:coverage:new",
    ]);
    expect(packageJson.scripts["test:coverage"]).toBe(
      `vitest run --coverage && ${packageJson.scripts["check:coverage:new"]}`,
    );
  });

  it("requires exact main-based release preflight and unconditional validation", () => {
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
    expect(release.jobs.preflight.if).toBe("github.ref == 'refs/heads/main'");
    expect(release.jobs.validate.needs).toBe("preflight");
    expect(release.jobs.payload.needs).toBe("preflight");
    expect(release.jobs.docker.needs).toEqual(["preflight", "payload"]);
    const order = ["npm run check", "npm run test:browser"].map((command) =>
      position(release.jobs.validate, command),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // A release validates everything: no step or job is impact-selected.
    for (const job of Object.values(release.jobs).filter(
      (entry) => entry !== release.jobs.preflight,
    ))
      expect(job.if).toBeUndefined();
    for (const job of Object.values(release.jobs))
      for (const step of job.steps) expect(step.if ?? "always()").toBe("always()");
    expect(release.permissions).toEqual({ contents: "read" });
    expect(ci.env?.IBM_TELEMETRY_DISABLED).toBe("true");
    expect(release.env?.IBM_TELEMETRY_DISABLED).toBe("true");
  });
});

describe("test result reporting and the CI passed gate", () => {
  it("keeps result files from every test job, pass or fail", () => {
    const uploads = (job) =>
      job.steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
    for (const job of [ci.jobs.check, ci.jobs.browser]) {
      const reports = uploads(job).find((step) => step.with.path === "test-results/reports/");
      expect(reports.if).toContain("always()");
    }
    // The reports have their own artifact, so the failure artifact does not upload them again.
    const failure = ci.jobs.browser.steps.find(
      (step) => step.if === "failure()" && step.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(failure.with.path).toContain("!test-results/reports/");
  });

  it("judges each merge queue entry on its own commit and retries registry stalls", () => {
    expect(ci.env.CODE60_COVERAGE_BASE).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub Actions expression
      "${{ github.event_name == 'merge_group' && 'HEAD^' || '' }}",
    );
    // The burn-in falls back to the same base when it has no pull request base of its own.
    expect(ci.jobs["burn-in"].steps.at(-1).env.CODE60_BURN_IN_BASE).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub Actions expression
      "${{ github.event.pull_request.base.sha }}",
    );
    expect(ci.env.npm_config_fetch_retries).toBe("5");
    expect(Number(ci.env.npm_config_fetch_retry_maxtimeout)).toBeGreaterThanOrEqual(60_000);
  });

  it("excludes quarantined tests from required runs and runs them in a non-required job", () => {
    expect(ci.env.CODE60_QUARANTINE).toBe("exclude");
    expect(release.jobs.validate.env.CODE60_QUARANTINE).toBe("exclude");
    expect(ci.jobs.quarantine.env.CODE60_QUARANTINE).toBe("only");
    expect(ci.jobs.quarantine["continue-on-error"]).toBe(true);
    expect(ci.jobs.passed.needs).not.toContain("quarantine");
  });

  it("summarizes retried passes and failures in every test job", () => {
    for (const job of [ci.jobs.check, ci.jobs.browser]) {
      const step = job.steps.find(
        (entry) => entry.run === "node scripts/flake-ledger.mjs summarize",
      );
      expect(step.if).toContain("always()");
    }
  });
});

describe("flake hunt and report workflows", () => {
  const hunt = parse(
    readFileSync(new URL("../.github/workflows/flake-hunt.yml", import.meta.url), "utf8"),
  );
  const report = parse(
    readFileSync(new URL("../.github/workflows/flake-report.yml", import.meta.url), "utf8"),
  );

  it("hunts nightly with ten shuffled, retry-free runs plus one under CPU pressure", () => {
    expect(hunt.on.schedule).toHaveLength(1);
    expect(hunt.on).toHaveProperty("workflow_dispatch");
    expect(hunt.permissions).toEqual({ contents: "read" });
    expect(hunt.jobs.shuffle.strategy.matrix.run).toHaveLength(10);
    expect(hunt.jobs.shuffle.strategy["fail-fast"]).toBe(false);
    for (const job of [hunt.jobs.shuffle, hunt.jobs.stress]) {
      const command = job.steps.map((step) => step.run ?? "").join("\n");
      expect(command).toContain("--sequence.shuffle");
      expect(command).toContain("--retry=0");
    }
    expect(hunt.jobs.stress.steps.map((step) => step.run ?? "").join("\n")).toContain(
      "stress-ng --cpu 2",
    );
  });

  it("repeats the platform contract suite on all three operating systems, retry-free", () => {
    const platform = hunt.jobs.platform;
    expect(platform.strategy).toEqual({
      "fail-fast": false,
      matrix: { os: ["ubuntu-24.04", "macos-15", "windows-2025"] },
    });
    const command = platform.steps.map((step) => step.run ?? "").join("\n");
    expect(command).toContain("npm run test:platform --");
    expect(command).toContain("--sequence.shuffle");
    expect(command).toContain("--retry=0");
    // Like L1 itself, no Electron and no packaging.
    expect(command).not.toMatch(/package:|electron/i);
    expect(hunt.jobs.report.needs).toEqual(["shuffle", "stress", "platform"]);
    // The report takes each record's operating system from the job that produced it.
    expect(JSON.stringify(hunt.jobs.report)).not.toContain('os:\\"linux\\"');
  });

  it("reports weekly with read-only access and never as a required check", () => {
    expect(report.on.schedule).toHaveLength(1);
    expect(report.permissions).toEqual({ contents: "read", actions: "read" });
    expect(JSON.stringify(report)).not.toContain("secrets.");
    expect(JSON.stringify(hunt)).not.toContain("secrets.");
  });
});

describe("desktop release dry run", () => {
  const workflow = (name) =>
    parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"));
  const runs = (job) => job.steps.map((step) => step.run ?? "").join("\n");

  it("hands the tested Windows tree to the release job, recorded before the tests", () => {
    const steps = workflow("desktop").jobs.package.steps;
    const index = (text) => steps.findIndex((step) => (step.run ?? "").includes(text));
    expect(index("desktop-tree.mjs write")).toBeGreaterThan(index("npm run package:desktop"));
    expect(index("desktop-tree.mjs write")).toBeLessThan(index("scripts/test-desktop.mjs"));
    expect(index("desktop-tree.mjs verify")).toBeGreaterThan(index("scripts/test-desktop.mjs"));
    const upload = steps.find((step) => step.with?.name === "desktop-tree-${{ matrix.target }}");
    expect(upload.if).toBe("runner.os == 'Windows' && inputs.journey != 'update'");
    expect(upload.with.path).toContain("tree.json");
    // Files whose names start with a dot are part of the tree the release job verifies.
    expect(upload.with["include-hidden-files"]).toBe(true);
  });

  it("builds every target unless a run started by hand narrows it", () => {
    const desktop = workflow("desktop");
    // L2 also covers next/** release branches before they land on main (KB-OPS-016).
    expect(desktop.on.push).toEqual({ branches: ["main", "next/**"] });
    const targets = ["darwin-arm64", "linux-x64", "linux-arm64", "win32-x64", "win32-arm64"];
    const { target, journey } = desktop.on.workflow_dispatch.inputs;
    expect(target).toMatchObject({ type: "choice", default: "all", options: ["all", ...targets] });
    expect(journey).toMatchObject({ type: "choice", default: "all", options: ["all", "update"] });
    // Pushes and nightly runs carry no inputs: an empty target means all five.
    const job = desktop.jobs.package;
    expect(job.strategy.matrix.target).toBe(
      `\${{ fromJSON((inputs.target || 'all') == 'all' && '${JSON.stringify(targets)}' || format('["{0}"]', inputs.target)) }}`,
    );
    // Every target has a runner of its own system and architecture.
    const runners = JSON.parse(
      /fromJSON\('(\{[^']+\})'\)\[matrix\.target\]/.exec(job["runs-on"])[1],
    );
    expect(runners).toEqual({
      "darwin-arm64": "macos-15",
      "linux-x64": "ubuntu-24.04",
      "linux-arm64": "ubuntu-24.04-arm",
      "win32-x64": "windows-2025",
      "win32-arm64": "windows-11-arm",
    });
    // The update journey alone skips packaging, the install journey and every upload, so such a
    // run hands nothing to a release. The update steps themselves never depend on the choice.
    const narrowed = (step) => (step.if ?? "").includes("inputs.journey != 'update'");
    const named = (text) =>
      job.steps.filter((step) =>
        `${step.name ?? ""} ${step.run ?? ""} ${step.uses ?? ""}`.includes(text),
      );
    for (const text of [
      "npm run package:desktop",
      "desktop-tree.mjs write",
      "Smoke test the packaged app",
      "desktop-tree.mjs verify",
      "actions/upload-artifact",
    ]) {
      expect(named(text).length, text).toBeGreaterThan(0);
      for (const step of named(text)) expect(narrowed(step), text).toBe(true);
    }
    for (const text of ["npm run package:payload", "test-desktop-update.mjs"]) {
      expect(named(text).length, text).toBeGreaterThan(0);
      for (const step of named(text)) expect(narrowed(step), text).toBe(false);
    }
  });

  it("never cancels a push or nightly run on main, so the release commit's run finishes", () => {
    const { concurrency } = workflow("desktop");
    // Evaluates the workflow's own expressions, which use only ==, !=, && and || on strings.
    const evaluate = (template, github) =>
      String(template).replace(/\$\{\{(.+?)\}\}/g, (_, expression) =>
        String(new Function("github", `return ${expression.replace(/([!=])=/g, "$1==")};`)(github)),
      );
    const run = (event_name, branch, sha) => {
      const github = { event_name, ref: `refs/heads/${branch}`, sha };
      return {
        group: evaluate(concurrency.group, github),
        cancel: evaluate(concurrency["cancel-in-progress"], github),
      };
    };
    const release = run("push", "main", "aaa");
    const nextMerge = run("push", "main", "bbb");
    // The next merge on main runs beside the release commit's run instead of cancelling it.
    expect(nextMerge.group).not.toBe(release.group);
    expect([release.cancel, nextMerge.cancel]).toEqual(["false", "false"]);
    // A nightly run of the same commit waits for its push run, and neither cancels the other.
    expect(run("schedule", "main", "aaa")).toEqual(release);
    expect(run("schedule", "main", "bbb").group).not.toBe(release.group);
    // A run started by hand on main replaces only an earlier run started by hand.
    const manual = run("workflow_dispatch", "main", "aaa");
    expect(manual.cancel).toBe("true");
    expect(manual.group).not.toBe(release.group);
    expect(run("workflow_dispatch", "main", "bbb").group).toBe(manual.group);
    // A newer push to a next/** branch still cancels the unfinished run of that branch.
    const next = run("push", "next/1.1", "aaa");
    expect(next).toEqual({ ...run("push", "next/1.1", "bbb"), cancel: "true" });
    expect(next.group).not.toBe(run("push", "next/1.2", "aaa").group);
    expect(run("workflow_dispatch", "next/1.1", "aaa").cancel).toBe("true");
  });

  it("signs only what an accepted run built, and neither builds nor publishes", () => {
    const release = workflow("release-desktop");
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
    expect(release.permissions).toEqual({ contents: "read", actions: "read" });
    const job = release.jobs.sign;
    expect(job.permissions).toBeUndefined();
    const text = JSON.stringify(release);
    for (const forbidden of [
      "secrets.",
      "package:payload",
      "package:desktop",
      "npm run build",
      "upload-artifact",
      "gh release",
      "npm publish",
    ])
      expect(text, forbidden).not.toContain(forbidden);
    // The commit comes from the accepted run, which must be a Desktop packages run that passed.
    const accepted = job.steps.find((step) => step.id === "accepted");
    expect(accepted.run).toContain('"$path" != ".github/workflows/desktop.yml"');
    expect(accepted.run).toContain('"$conclusion" != "success"');
    // next/** branches also run Desktop packages, but only a run on main can be released.
    expect(accepted.run).toContain('[ "$branch" = "main" ]');
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout.with.ref).toBe("${{ steps.accepted.outputs.sha }}");
    const download = job.steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download.with["run-id"]).toBe("${{ inputs.run }}");
    expect(runs(job)).toContain('--commit "${{ steps.accepted.outputs.sha }}"');
    // The certificate made for the run cannot leave it.
    expect(runs(job)).toContain("-KeyExportPolicy NonExportable");
  });
});

describe("workflow expressions GitHub rejects", () => {
  it("never uses hashFiles in a job-level condition, which makes the whole workflow invalid", async () => {
    const { readdir } = await import("node:fs/promises");
    const directory = new URL("../.github/workflows/", import.meta.url);
    for (const file of (await readdir(directory)).filter((name) => /\.ya?ml$/.test(name))) {
      const workflow = parse(await readFile(new URL(file, directory), "utf8"));
      for (const [name, job] of Object.entries(workflow.jobs ?? {}))
        expect(String(job.if ?? ""), `${file} job ${name}`).not.toContain("hashFiles");
    }
  });

  it("decides whether quarantined tests exist inside the quarantine job, step by step", () => {
    const job = ci.jobs.quarantine;
    expect(job.if).toBeUndefined();
    const check = job.steps.find((step) => step.id === "quarantined");
    expect(check.run).toContain("test/quarantine.json");
    const gated = job.steps.filter((step) =>
      String(step.if ?? "").includes("steps.quarantined.outputs.any"),
    );
    expect(gated.map((step) => step.run).filter(Boolean)).toContain(
      "node scripts/run-quarantine.mjs",
    );
  });
});

describe("burn-in of changed tests", () => {
  it("runs in the required gate on full history, shuffled and without retries", () => {
    const job = ci.jobs["burn-in"];
    expect(ci.jobs.passed.needs).toContain("burn-in");
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout.with["fetch-depth"]).toBe(0);
    expect(job.steps.some((step) => step.run === "node scripts/burn-in.mjs")).toBe(true);
  });
});

describe("nightly Windows tests", () => {
  const workflow = parse(
    readFileSync(new URL("../.github/workflows/windows-tests.yml", import.meta.url), "utf8"),
  );

  it("runs the whole suite on Windows every night, read-only and never on a pull request", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(JSON.stringify(workflow)).not.toContain("secrets.");
    expect(Object.keys(workflow.jobs)).toEqual(["test"]);
    const job = workflow.jobs.test;
    expect(job["runs-on"]).toBe("windows-2025");
    // A failure must show: this job is the evidence for the Windows support tier.
    expect(job).not.toHaveProperty("continue-on-error");
    const command = job.steps.map((step) => step.run ?? "").join("\n");
    expect(command).toContain("npm test -- --retry=0");
    expect(command).not.toMatch(/CODE60_QUARANTINE|--exclude|--bail/);
  });
});
