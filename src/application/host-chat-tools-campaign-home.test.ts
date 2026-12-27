import { describe, expect, it, vi } from "vitest";
import {
  CAMPAIGN_HOME_REFUSALS,
  CAMPAIGN_HOME_RESULTS,
  CAMPAIGN_HOME_TOOL_NAME,
} from "../bridge/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import { AssistantCampaign } from "./assistant-campaign.js";
import { CampaignHomeTabs } from "./campaign-home-tabs.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import { HostChatTools, type HostChatToolsPorts } from "./host-chat-tools.js";

const CAMPAIGN = "00000000-0000-4000-8000-000000000001";
type Context = Parameters<SessionResourceFactory>[0];
const context = (runId: string): Context => ({
  runId,
  provider: "fixture",
  cwd: "/project",
  controls: { idle: () => false, canRestore: () => false, reconnect: async () => {} },
});

type Call = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

/** A broker that records what each session is offered. */
function broker() {
  const calls: Call[] = [];
  const expose: NonNullable<ReturnType<NonNullable<HostChatToolsPorts["expose"]>>> = async (
    input,
  ) => {
    calls.push(input.call);
    return { descriptor: { name: input.id } as never, revoke: async () => {} };
  };
  return { calls, expose };
}

/** What a test does with a host's Campaign Home requests. */
function driving(home: CampaignHomeTabs, calls: Call[]) {
  return {
    home,
    /** The page takes the one waiting request. */
    take(already = false) {
      const [request] = home.requests();
      if (!request) throw new Error("No request waits");
      expect(home.claim({ id: request.id, already })).toBe(true);
      return request;
    },
    /** Calls the tool of the one session offered it. */
    call() {
      const [only] = calls;
      if (!only) throw new Error("No session was offered the tool");
      return only(CAMPAIGN_HOME_TOOL_NAME, {}, new AbortController().signal);
    },
    offered: () => calls.length,
  };
}

/** Campaign Home requests by themselves, as a campaign assistant's host is given them. */
function homeTabs() {
  const { calls, expose } = broker();
  const home = new CampaignHomeTabs({
    state: (campaign) => (campaign === CAMPAIGN ? "active" : undefined),
    changed: () => {},
    expose: () => expose,
  });
  return driving(home, calls);
}

/** A project with one chat that dispatched `worker`, in a campaign or not. */
function project(campaign: boolean) {
  const coordinator = new ConversationCoordinator({
    directory: () => "/project",
    view: () => undefined,
    closing: () => false,
    changed: () => {},
    formatUpdates: JSON.stringify,
    deliver: () => Promise.resolve(true),
    mail: () => ({ closed: () => {} }) as never,
  });
  const session = coordinator.current;
  if (campaign) session.campaign = { id: CAMPAIGN } as never;
  coordinator.register("worker", session, "/project", "codex");
  const linked = new Map<string, string>();
  const { calls, expose } = broker();
  const changed = vi.fn();
  const current = { state: { conversations: coordinator, workspace: { dir: "/project" } } };
  const chatTools = new HostChatTools({
    projects: { current, run: (_owner: unknown, operation: () => unknown) => operation() },
    campaigns: () => ({
      rulesText: vi.fn(),
      records: () => [{ id: CAMPAIGN, archived: false }],
      campaignOfAgent: (folder: string, runId: string) =>
        folder === "/project" ? linked.get(runId) : undefined,
    }),
    changed,
    expose: () => expose,
  } as unknown as HostChatToolsPorts);
  return { chatTools, session, linked, changed, ...driving(chatTools.campaignHome, calls) };
}

describe("a Work Owner's open of Campaign Home", () => {
  it("opens the tab of its own chat for its own campaign, without asking the person", async () => {
    const owner = project(true);
    const result = owner.chatTools.callChatTool(CAMPAIGN_HOME_TOOL_NAME, {}, owner.session);
    expect(owner.take()).toMatchObject({ campaign: CAMPAIGN, chat: { kind: "owner" } });
    await expect(result).resolves.toEqual({ result: CAMPAIGN_HOME_RESULTS.opened });
    // The page is told when the request starts to wait and again when it is taken.
    expect(owner.changed).toHaveBeenCalledTimes(2);
  });

  it("withdraws its request when its call is cancelled", async () => {
    const owner = project(true);
    const cancel = new AbortController();
    const result = owner.chatTools.callChatTool(
      CAMPAIGN_HOME_TOOL_NAME,
      {},
      owner.session,
      cancel.signal,
    );
    expect(owner.home.requests()).toHaveLength(1);
    cancel.abort();
    expect(owner.home.requests()).toEqual([]);
    await expect(result).resolves.toEqual({ result: CAMPAIGN_HOME_RESULTS.unshown });
  });

  it("refuses a chat that leads no campaign, and any input", async () => {
    const plain = project(false);
    await expect(
      plain.chatTools.callChatTool(CAMPAIGN_HOME_TOOL_NAME, {}, plain.session),
    ).rejects.toThrow(CAMPAIGN_HOME_REFUSALS.none);
    const owner = project(true);
    await expect(
      owner.chatTools.callChatTool(CAMPAIGN_HOME_TOOL_NAME, { campaign: "x" }, owner.session),
    ).rejects.toThrow(CAMPAIGN_HOME_REFUSALS.input);
    expect(plain.home.requests()).toEqual([]);
    expect(owner.home.requests()).toEqual([]);
  });
});

describe("a Work Owner's subagent", () => {
  it("is offered the tool, which opens the tab of the subagent's own chat", async () => {
    const owner = project(true);
    const resources = await owner.chatTools.workerHomeResources()?.(context("worker"));
    expect(resources?.servers).toHaveLength(1);
    const result = owner.call();
    expect(owner.take(true)).toMatchObject({
      campaign: CAMPAIGN,
      chat: { kind: "worker", id: "worker" },
    });
    await expect(result).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_RESULTS.already }],
      isError: false,
    });
  });

  it("is refused once its Work Owner's chat is revoked, as that Work Owner is", async () => {
    const owner = project(true);
    await owner.chatTools.workerHomeResources()?.(context("worker"));
    owner.session.revoked = true;
    await expect(owner.call()).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_REFUSALS.none }],
      isError: true,
    });
    // The Work Owner of a revoked chat is refused every tool, this one included.
    await expect(
      owner.chatTools.callChatTool(CAMPAIGN_HOME_TOOL_NAME, {}, owner.session),
    ).rejects.toThrow("no longer current");
    expect(owner.home.requests()).toEqual([]);
    // A session that starts under a revoked chat is offered nothing.
    const late = await owner.chatTools.workerHomeResources()?.(context("worker"));
    expect(late?.servers).toEqual([]);
    // Its campaign's rules still lead its turns: only the tool is refused.
    expect(owner.chatTools.workerCampaignRules("worker")).toHaveProperty("campaignRules");
  });

  it("is offered nothing when its chat leads no campaign", async () => {
    const plain = project(false);
    const resources = await plain.chatTools.workerHomeResources()?.(context("worker"));
    expect(resources?.servers).toEqual([]);
    expect(plain.offered()).toBe(0);
  });

  it("is known by the campaign task it was dispatched for, when no chat knows it", async () => {
    const plain = project(false);
    plain.linked.set("gone", CAMPAIGN);
    const resources = await plain.chatTools.workerHomeResources()?.(context("gone"));
    expect(resources?.servers).toHaveLength(1);
    void plain.call();
    expect(plain.take()).toMatchObject({
      campaign: CAMPAIGN,
      chat: { kind: "worker", id: "gone" },
    });
  });
});

describe("a campaign assistant", () => {
  const assistant = (home?: CampaignHomeTabs) =>
    new AssistantCampaign(
      {
        campaigns: () => ({}) as never,
        databaseEpoch: () => 1,
        ...(home ? { home: () => home } : {}),
      },
      CAMPAIGN,
      "assistant-1",
    );

  it("withdraws its request when its call is cancelled", async () => {
    const { home } = homeTabs();
    const cancel = new AbortController();
    const result = assistant(home).openHome({}, cancel.signal);
    expect(home.requests()).toHaveLength(1);
    cancel.abort();
    expect(home.requests()).toEqual([]);
    await expect(result).resolves.toEqual({ result: CAMPAIGN_HOME_RESULTS.unshown });
  });

  it("opens the tab of its own chat for its own campaign", async () => {
    const { home, take } = homeTabs();
    const result = assistant(home).openHome({});
    expect(take()).toMatchObject({
      campaign: CAMPAIGN,
      chat: { kind: "assistant", id: "assistant-1" },
    });
    await expect(result).resolves.toEqual({ result: CAMPAIGN_HOME_RESULTS.opened });
  });

  it("gives its subagents the tool for their own chats", async () => {
    const { home, take, call } = homeTabs();
    const resources = await assistant(home).homeResources()?.(context("run-9"));
    expect(resources?.servers).toHaveLength(1);
    const result = call();
    expect(take()).toMatchObject({ campaign: CAMPAIGN, chat: { kind: "worker", id: "run-9" } });
    await expect(result).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_RESULTS.opened }],
      isError: false,
    });
  });

  it("says the tab could not be shown where Code60 has no page to ask", async () => {
    await expect(assistant().openHome({})).resolves.toEqual({
      result: CAMPAIGN_HOME_RESULTS.unshown,
    });
    expect(assistant().homeResources()).toBeUndefined();
  });
});
