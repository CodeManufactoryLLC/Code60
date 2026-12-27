import { describe, expect, it, vi } from "vitest";
import type { Workspace } from "../core/index.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "./host-chat-tools.js";
import { HostRuns, type HostRunsPorts } from "./host-runs.js";

const recovery = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("../core/index.js", async (original) => {
  const actual = await original<typeof import("../core/index.js")>();
  return {
    ...actual,
    prepareRecovery: async (...args: unknown[]) => {
      recovery.calls.push(args);
      throw new Error("stopped here");
    },
  };
});

const CAMPAIGN = "00000000-0000-4000-8000-000000000001";

/** A project with one chat that dispatched `worker`, in a campaign or not. */
function project(campaign: boolean) {
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: () => {},
    formatUpdates: JSON.stringify,
    deliver: () => Promise.resolve(true),
    mail: () => ({}) as never,
  });
  const session = coordinator.current;
  if (campaign) session.campaign = { id: CAMPAIGN } as never;
  coordinator.register("worker", session, "/project", "codex");
  const rulesText = vi.fn((id: string | undefined) =>
    id === CAMPAIGN ? "--- Campaign rules ---" : undefined,
  );
  const projects = { current: { state: { conversations: coordinator } } };
  const chatTools = new HostChatTools({
    projects,
    campaigns: () => ({ rulesText }),
  } as unknown as HostChatToolsPorts);
  return { chatTools, projects, rulesText };
}

describe("a chat worker's campaign rules once its run is continued (B1)", () => {
  it("reads its Work Owner's campaign rules, and none for another chat's or an unknown worker", () => {
    const owner = project(true);
    expect(owner.chatTools.workerCampaignRules("worker").campaignRules?.()).toBe(
      "--- Campaign rules ---",
    );
    expect(owner.chatTools.workerCampaignRules("other")).toEqual({});
    expect(project(false).chatTools.workerCampaignRules("worker")).toEqual({});
  });

  it("hands the reader to a restored and a handed-off run", async () => {
    const { chatTools, projects } = project(true);
    const runs = new HostRuns({
      projects,
      chatTools,
      deps: {},
      env: {},
      memory: { attach: (deps: unknown) => deps },
      enabledConfig: async () => ({}),
      requireEnabled: () => {},
      modelDefaults: { selections: () => [] },
      connectorResources: () => undefined,
      codebaseSessionResources: () => undefined,
      savedPrompts: () => ({}),
    } as unknown as HostRunsPorts);
    const record = { id: "worker", agent: "codex", acpSessionId: "s1" };
    const recoverable = runs as unknown as { recoverableRun(): Promise<unknown> };
    vi.spyOn(recoverable, "recoverableRun").mockResolvedValue({ record });
    const workspace = { store: { readEvents: async () => [] } } as unknown as Workspace;
    recovery.calls.length = 0;
    expect((await runs.resumeRun(workspace, "worker")).type).toBe("handoff-required");
    await expect(runs.handoffRun(workspace, "worker", "carry on", "gone")).rejects.toThrow(
      "stopped here",
    );
    expect(recovery.calls).toHaveLength(2);
    for (const args of recovery.calls) {
      const continued = args[9] as { campaignRules?: () => string | undefined };
      expect(continued.campaignRules?.()).toBe("--- Campaign rules ---");
    }
  });
});
