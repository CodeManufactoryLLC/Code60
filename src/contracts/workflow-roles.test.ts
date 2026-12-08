import { describe, expect, it } from "vitest";
import { automationDraftSchema } from "./automation.js";
import {
  WORKFLOW_PARALLEL_LIMIT,
  workflowRolePlan,
  workflowRoleProviders,
  workflowRoleSettings,
} from "./workflow-roles.js";
import { workflowTemplateFieldsSchema } from "./workflow-templates.js";
import { workflowDraftSchema } from "./workflows.js";

const task = { name: "Task", instructions: "I", verify: "V", checks: [] };

describe("workflow role settings", () => {
  it("leaves a plan without settings as it was: one provider and, with stages, a coordinator", () => {
    expect(workflowRolePlan(false, "claude", {})).toEqual({});
    expect(workflowRolePlan(true, "claude", {})).toEqual({ coordinator: true });
    expect(workflowRoleSettings(true, "claude", {})).toEqual({});
    expect(workflowRoleProviders({})).toEqual([]);
  });

  it("names a role only when its provider is not the workflow's own", () => {
    const plan = workflowRolePlan(true, "claude", {
      agents: { verifier: "codex", coordinator: "claude" },
    });
    expect(plan).toEqual({ agents: { verifier: "codex" }, coordinator: true });
    expect(
      workflowRoleProviders(
        workflowRolePlan(true, "claude", { agents: { verifier: "codex", coordinator: "codex" } }),
      ),
    ).toEqual(["codex"]);
    // Without a provider of its own, every named role is another provider.
    expect(workflowRolePlan(false, undefined, { agents: { verifier: "codex" } })).toEqual({
      agents: { verifier: "codex" },
    });
  });

  it("keeps the coordinator and the limit for a plan with stages only", () => {
    const settings = { agents: { coordinator: "codex" }, coordinator: true, maxParallel: 2 };
    expect(workflowRolePlan(false, "claude", settings)).toEqual({});
    expect(workflowRoleSettings(false, "claude", { ...settings, coordinator: false })).toEqual({});
    expect(workflowRolePlan(true, "claude", settings)).toEqual({
      agents: { coordinator: "codex" },
      coordinator: true,
      maxParallel: 2,
    });
    // Only what differs from the defaults is saved.
    expect(workflowRoleSettings(true, "claude", settings)).toEqual({
      agents: { coordinator: "codex" },
      maxParallel: 2,
    });
    expect(workflowRoleSettings(true, "claude", { maxParallel: WORKFLOW_PARALLEL_LIMIT })).toEqual(
      {},
    );
  });

  it("gives a coordinator that is off no provider", () => {
    const off = { agents: { verifier: "codex", coordinator: "gemini" }, coordinator: false };
    expect(workflowRolePlan(true, "claude", off)).toEqual({
      agents: { verifier: "codex" },
      coordinator: false,
    });
    expect(workflowRoleSettings(true, "claude", off)).toEqual({
      agents: { verifier: "codex" },
      coordinator: false,
    });
  });

  it("is accepted, within its limits, by a draft, a template and a scheduled job", () => {
    const roles = { agents: { verifier: "codex" }, coordinator: false, maxParallel: 1 };
    const draft = {
      name: "W",
      repositoryToken: "22222222-2222-4222-8222-222222222222",
      tasks: [task],
      repairs: 2,
      retries: 2,
      autoApprove: true,
    };
    expect(workflowDraftSchema.parse({ ...draft, ...roles })).toMatchObject(roles);
    expect(workflowDraftSchema.parse(draft)).not.toHaveProperty("agents");
    for (const bad of [
      { maxParallel: 0 },
      { maxParallel: WORKFLOW_PARALLEL_LIMIT + 1 },
      { agents: { verifier: "" } },
      { agents: { worker: "codex" } },
      { coordinator: "codex" },
    ])
      expect(workflowDraftSchema.safeParse({ ...draft, ...bad }).success).toBe(false);

    const template = {
      name: "T",
      description: "",
      parameters: [],
      tasks: [task],
      settings: { repairs: 2, retries: 2, autoApprove: true, ...roles },
    };
    expect(workflowTemplateFieldsSchema.parse(template).settings).toMatchObject(roles);

    const job = {
      name: "Nightly",
      enabled: false,
      trigger: { type: "schedule", schedule: { type: "daily", time: "09:00", timeZone: "UTC" } },
      action: {
        type: "workflow",
        provider: "claude",
        repository: "/work/project",
        baseBranch: "main",
        tasks: [task],
        repairs: 1,
        retries: 1,
        autoApprove: true,
      },
    };
    const withRoles = (extra: object) => ({ ...job, action: { ...job.action, ...extra } });
    expect(automationDraftSchema.parse(withRoles(roles)).action).toMatchObject(roles);
    // A person never supplies the pins; a provider is named like any other agent.
    expect(automationDraftSchema.safeParse(withRoles({ agentHashes: {} })).success).toBe(false);
    expect(
      automationDraftSchema.safeParse(withRoles({ agents: { verifier: "not a name" } })).success,
    ).toBe(false);
  });
});
