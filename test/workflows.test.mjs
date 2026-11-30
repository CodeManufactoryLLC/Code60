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

  it("requires the real aggregate CI check from GitHub Actions on an up-to-date branch", () => {
    const checks = protection.rules.find((rule) => rule.type === "required_status_checks");
    expect(checks.parameters).toEqual({
      strict_required_status_checks_policy: true,
      do_not_enforce_on_create: false,
      required_status_checks: [{ context: ci.jobs.passed.name, integration_id: 15368 }],
    });
    // Every PR must emit the required check, including documentation-only PRs.
    expect(ci.on.pull_request).toBeNull();
    expect(ci.on.push).toEqual({ branches: ["main"] });
    expect(ci.on).toHaveProperty("workflow_dispatch", null);
    expect(ci.jobs.passed.if).toBe("always()");
    expect(ci.jobs.passed.needs).toEqual(["impact", "check", "browser", "payload", "docker"]);
  });
});

// Code60 ships only as a Docker image: validation is Linux-only and ends in image acceptance.
describe("Docker-only validation", () => {
  const exec = "npm run devcontainer -- exec ";
  const verifyArtifact = "npm run verify:artifact -- release/payloads/linux-x64.json";
  const imageTest = "npm run test:docker -- release/payloads/linux-x64.json";
  const workflows = [
    ["ci", ci],
    ["release", release],
  ];
  const position = (job, command) => job.steps.findIndex((step) => step.run === command);

  it("keeps only Linux jobs and no native distribution acceptance", async () => {
    expect(Object.keys(ci.jobs)).toEqual([
      "impact",
      "check",
      "browser",
      "payload",
      "docker",
      "passed",
    ]);
    expect(Object.keys(release.jobs)).toEqual(["preflight", "validate", "payload", "docker"]);
    for (const [, workflow] of workflows) {
      for (const job of Object.values(workflow.jobs)) expect(job["runs-on"]).toBe("ubuntu-24.04");
      const text = JSON.stringify(workflow);
      for (const forbidden of [
        "macos",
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
    for (const removed of ["native-tests.yml", "native-validation.yml"])
      await expect(
        access(new URL(`../.github/workflows/${removed}`, import.meta.url)),
      ).rejects.toThrow();
  });

  it.each(workflows)(
    "builds and proves the Linux payload in the dev container (%s)",
    (_name, workflow) => {
      const producer = workflow.jobs.payload;
      expect(producer.env).toEqual({ COMPOSE_BAKE: "false" });
      expect(producer["timeout-minutes"]).toBe(20);
      const order = [
        "npm run devcontainer -- up",
        `${exec}npm ci`,
        `${exec}npm run prepare:models`,
        `${exec}env CODE60_REQUIRE_NATIVE_PROCESS_INSPECTION=1 npx --no-install vitest run src/platform/process-identity.test.ts`,
        `${exec}npm run package:payload`,
        `${exec}npm run test:payload`,
        "npm run devcontainer -- down",
      ].map((command) => position(producer, command));
      expect(order.every((index) => index >= 0)).toBe(true);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(producer.steps[order.at(-1)].if).toBe("always()");
      const upload = producer.steps.find((step) => step.with?.name === "code60-linux-payload");
      expect(upload.if).toBeUndefined();
      expect(upload.with).toMatchObject({
        path: "release/payloads/",
        "if-no-files-found": "error",
      });
    },
  );

  it.each(workflows)(
    "accepts the image built from the verified payload (%s)",
    (_name, workflow) => {
      const job = workflow.jobs.docker;
      expect([job.needs].flat()).toContain("payload");
      expect(job["timeout-minutes"]).toBe(25);
      expect(job.steps[0].with.ref).toBe(workflow.jobs.payload.steps[0].with.ref);
      expect(
        job.steps.some(
          (step) =>
            step.name === "Prepare isolated runner Docker engine" && step["timeout-minutes"] === 2,
        ),
      ).toBe(true);
      const download = job.steps.findIndex((step) =>
        step.uses?.startsWith("actions/download-artifact@"),
      );
      expect(job.steps[download].with).toEqual({
        name: "code60-linux-payload",
        path: "release/payloads/",
      });
      expect(download).toBeLessThan(position(job, verifyArtifact));
      expect(position(job, verifyArtifact)).toBeLessThan(position(job, imageTest));
      const evidence = job.steps.find((step) => step.with?.name?.endsWith("acceptance-evidence"));
      expect(evidence.if).toBe("always()");
      expect(evidence.with.path).toContain("test-results/artifact-handoff/");
      expect(evidence.with.path).toContain("test-results/docker/");
    },
  );

  it("uses Node 24, runs the real browser journeys and gates on the aggregate check", () => {
    for (const name of ["check", "browser", "payload", "docker"])
      expect(
        ci.jobs[name].steps.some(
          (step) =>
            step.uses?.startsWith("actions/setup-node") && step.with["node-version"] === "24",
        ),
      ).toBe(true);
    expect(position(ci.jobs.browser, "npm run test:browser")).toBeGreaterThanOrEqual(0);
    expect(packageJson.scripts["test:browser"]).toBe("npm run build && playwright test");
    expect(ci.jobs.docker.needs).toEqual(["impact", "payload"]);
    const passedStep = ci.jobs.passed.steps.at(-1);
    expect(passedStep.env.CI_NEEDS).toContain("toJSON(needs)");
    expect(passedStep.run).toBe("node scripts/ci-impact.mjs gate");
    for (const job of ["check", "browser", "payload", "docker"])
      expect(ci.jobs[job].if).toBe(`contains(fromJSON(needs.impact.outputs.jobs), '${job}')`);
  });

  it("requires exact main-based release preflight and unconditional validation", () => {
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
    expect(release.jobs.preflight.if).toBe("github.ref == 'refs/heads/main'");
    expect(release.jobs.validate.needs).toBe("preflight");
    expect(release.jobs.payload.needs).toBe("preflight");
    expect(release.jobs.docker.needs).toEqual(["preflight", "payload"]);
    const order = ["npm run check", "npm run test:browser", "node scripts/test-rag-model.mjs"].map(
      (command) => position(release.jobs.validate, command),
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
