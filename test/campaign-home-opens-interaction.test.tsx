import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApplicationClient, CampaignHomeRequest } from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import { useCampaignHomeOpens } from "../src/renderer/campaigns/campaign-home-opens.js";
import {
  emptyFileTabs,
  type FileTabAction,
  type FileTabs,
  updateFileTabs,
} from "../src/renderer/file-tabs.js";

// The page's side of an agent's open of the Campaign Home tab, with the hook's real effects.

const request = (id: string, chat: CampaignHomeRequest["chat"]): CampaignHomeRequest => ({
  id,
  campaign: "w",
  chat,
});
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(() => runtime.current?.unmount());

describe("useCampaignHomeOpens", () => {
  function page(start: { chatKey?: string; onShow?: boolean; stands?: boolean } = {}) {
    const state = {
      requests: [] as CampaignHomeRequest[],
      chatKey: start.chatKey as string | undefined,
      onShow: start.onShow ?? true,
      // Every chat's own tabs, by the chat's key.
      tabs: {} as Record<string, FileTabs>,
      hosted: true,
      // The chat on show belongs to no campaign.
      stray: false,
    };
    const claim = vi.fn(async (_claim: { id: string; already: boolean }) => start.stands ?? true);
    const reveal = vi.fn();
    const actions: FileTabAction[] = [];
    const closed: number[] = [];
    // All the hook is given of Code60: it has no way to open a chat, a page or a window.
    const api = { claimCampaignHome: claim } as unknown as ApplicationClient;
    const render = async () => {
      const once = () =>
        runtime.current?.render(() => {
          const key = state.chatKey;
          useCampaignHomeOpens({
            api,
            requests: state.requests,
            chatKey: key,
            onShow: state.onShow,
            tabs: key && state.hosted ? (state.tabs[key] ?? emptyFileTabs()) : undefined,
            add: (action) => {
              actions.push(action);
              if (key) state.tabs[key] = updateFileTabs(state.tabs[key] ?? emptyFileTabs(), action);
            },
            reveal,
            stray: state.stray,
            close: (id) => {
              closed.push(id);
              if (key)
                state.tabs[key] = updateFileTabs(state.tabs[key] ?? emptyFileTabs(), {
                  type: "close",
                  id,
                });
            },
          });
        });
      once();
      await settle();
      once();
      await settle();
      once();
    };
    return { state, claim, reveal, actions, closed, render };
  }
  const kinds = (tabs: FileTabs | undefined) => tabs?.entries.map((tab) => tab.kind) ?? [];

  it("opens and selects the tab beside the agent's chat on show, and opens the Sidecar", async () => {
    const { state, claim, reveal, render } = page({ chatKey: "owner:w" });
    state.tabs["owner:w"] = updateFileTabs(emptyFileTabs(), { type: "changes" });
    state.requests = [request("1", { kind: "owner" })];
    await render();
    expect(claim).toHaveBeenCalledWith({ id: "1", already: false });
    expect(kinds(state.tabs["owner:w"])).toEqual(["changes", "campaign-home"]);
    expect(state.tabs["owner:w"]?.active).toBe(2);
    expect(reveal).toHaveBeenCalledTimes(1);
    // The same request seen again in a later snapshot is not taken twice.
    await render();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it("changes nothing but the Sidecar: an agent's open adds no chat tab or page tab", async () => {
    const { state, claim, reveal, actions, closed, render } = page({ chatKey: "owner:w" });
    state.requests = [request("1", { kind: "owner" }), request("2", { kind: "worker", id: "r" })];
    await render();
    // Its whole effect on the page: one Sidecar tab action for the chat on show, and the Sidecar
    // opened. The open for the other chat waits and touches nothing.
    expect(actions).toEqual([{ type: "campaign-home" }]);
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(closed).toEqual([]);
    expect(claim.mock.calls.map(([taken]) => taken.id)).toEqual(["1", "2"]);
  });

  it("closes the tab of a chat that stops belonging to a campaign, and keeps its other tabs", async () => {
    const { state, actions, closed, reveal, render } = page({ chatKey: "owner:w" });
    let tabs = updateFileTabs(emptyFileTabs(), { type: "browse" });
    tabs = updateFileTabs(tabs, { type: "campaign-home" });
    tabs = updateFileTabs(tabs, { type: "changes" });
    state.tabs["owner:w"] = tabs;
    await render();
    // While it belongs to a campaign nothing is closed.
    expect(closed).toEqual([]);
    state.stray = true;
    await render();
    expect(closed).toEqual([2]);
    expect(kinds(state.tabs["owner:w"])).toEqual(["explorer", "changes"]);
    expect(state.tabs["owner:w"]?.active).toBe(3);
    // An agent's open that was still waiting for this chat is dropped with it: no tab comes back.
    await render();
    expect(closed).toEqual([2]);
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("gives a chat of no campaign no tab for an open taken just before it left", async () => {
    const { state, actions, closed, render } = page({ chatKey: "assistant:a" });
    state.requests = [request("1", { kind: "worker", id: "r" })];
    await render();
    state.requests = [];
    state.chatKey = "worker:r";
    state.stray = true;
    await render();
    expect(actions).toEqual([]);
    expect(closed).toEqual([]);
    expect(kinds(state.tabs["worker:r"])).toEqual([]);
  });

  it("adds no tab for a claim answered after the chat left its campaign", async () => {
    const { state, claim, reveal, actions, closed, render } = page({ chatKey: "owner:w" });
    // Code60's answer to the claim is still on its way when the chat stops belonging.
    let answer: (stands: boolean) => void = () => {};
    claim.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    state.requests = [request("1", { kind: "owner" })];
    await render();
    expect(claim).toHaveBeenCalledTimes(1);
    state.stray = true;
    await render();
    answer(true);
    await render();
    // No tab is added and then closed, and the Sidecar is not opened.
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    expect(closed).toEqual([]);
    expect(kinds(state.tabs["owner:w"])).toEqual([]);
    // Nor does it come back if the chat belongs to a campaign again later.
    state.stray = false;
    await render();
    expect(actions).toEqual([]);
  });

  it("selects the tab that is there and says so, adding no second one", async () => {
    const { state, claim, render } = page({ chatKey: "owner:w" });
    let tabs = updateFileTabs(emptyFileTabs(), { type: "campaign-home" });
    tabs = updateFileTabs(tabs, { type: "changes" });
    state.tabs["owner:w"] = tabs;
    await render();
    state.requests = [request("1", { kind: "owner" })];
    await render();
    expect(claim).toHaveBeenCalledWith({ id: "1", already: true });
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home", "changes"]);
    expect(state.tabs["owner:w"]?.active).toBe(1);
  });

  it("leaves the chat on show alone when the open is for another chat, until that chat is shown", async () => {
    const { state, reveal, actions, render } = page({ chatKey: "assistant:a" });
    const before = updateFileTabs(emptyFileTabs(), { type: "changes" });
    state.tabs["assistant:a"] = before;
    state.requests = [request("1", { kind: "worker", id: "r" })];
    await render();
    expect(state.tabs["assistant:a"]).toBe(before);
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    // The person shows the subagent's chat: its tab is there and selected, the Sidecar as it was.
    state.requests = [];
    state.chatKey = "worker:r";
    await render();
    expect(kinds(state.tabs["worker:r"])).toEqual(["campaign-home"]);
    expect(state.tabs["worker:r"]?.active).toBe(1);
    expect(state.tabs["assistant:a"]).toBe(before);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("adds the tab but leaves a closed Sidecar closed while the agent's chat is not on show", async () => {
    // The chat is the selected one, but a page or Campaign Home stands over it.
    const { state, reveal, render } = page({ chatKey: "owner:w", onShow: false });
    state.requests = [request("1", { kind: "owner" })];
    await render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("waits while the chat has no Sidecar to hold the tab", async () => {
    const { state, actions, render } = page({ chatKey: "owner:w" });
    state.hosted = false;
    state.requests = [request("1", { kind: "owner" })];
    await render();
    expect(actions).toEqual([]);
    state.hosted = true;
    await render();
    expect(actions).toEqual([{ type: "campaign-home" }]);
  });

  it("changes no tab when Code60 says the request no longer stands, or cannot be reached", async () => {
    const refused = page({ chatKey: "owner:w", stands: false });
    refused.state.requests = [request("1", { kind: "owner" })];
    await refused.render();
    expect(refused.claim).toHaveBeenCalledTimes(1);
    expect(refused.actions).toEqual([]);
    expect(refused.reveal).not.toHaveBeenCalled();

    const failed = page({ chatKey: "owner:w" });
    failed.claim.mockRejectedValue(new Error("offline"));
    failed.state.requests = [request("2", { kind: "owner" })];
    await failed.render();
    expect(failed.actions).toEqual([]);
  });
});
