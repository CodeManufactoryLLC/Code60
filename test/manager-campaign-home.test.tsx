import { afterEach, describe, expect, it, vi } from "vitest";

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

import {
  type ManagerHome,
  useManagerCampaignHome,
} from "../src/renderer/campaigns/campaign-home-opens.js";
import {
  emptyFileTabs,
  type FileTabAction,
  type FileTabs,
  updateFileTabs,
} from "../src/renderer/file-tabs.js";

// Campaign Home beside the Campaign Manager's chat when the person opens that chat (R5).

afterEach(() => runtime.current?.unmount());

describe("useManagerCampaignHome", () => {
  function page(start: { chatKey?: string; home?: ManagerHome } = {}) {
    const state = {
      opens: 0,
      passive: false,
      chatKey: start.chatKey as string | undefined,
      home: start.home ?? ("live" as ManagerHome),
      onShow: true,
      hosted: true,
      // Every chat's own tabs, by the chat's key.
      tabs: {} as Record<string, FileTabs>,
    };
    const reveal = vi.fn();
    const actions: FileTabAction[] = [];
    const once = () =>
      runtime.current?.render(() => {
        const key = state.chatKey;
        useManagerCampaignHome({
          opens: state.opens,
          passive: () => state.passive,
          chatKey: key,
          home: state.home,
          onShow: state.onShow,
          tabs: key && state.hosted ? (state.tabs[key] ?? emptyFileTabs()) : undefined,
          add: (action) => {
            actions.push(action);
            if (key) state.tabs[key] = updateFileTabs(state.tabs[key] ?? emptyFileTabs(), action);
          },
          reveal,
        });
      });
    // Rendered until its effects settle, as the page renders again after each change.
    const render = () => {
      once();
      once();
      once();
    };
    /** The person opens a chat: from the header, a link, search or Relay, or a tab (passive). */
    const open = (chatKey: string, passive = false) => {
      state.chatKey = chatKey;
      state.passive = passive;
      state.opens++;
      render();
    };
    // Mounted with the page, before the person opens anything.
    render();
    return { state, reveal, actions, render, open };
  }
  const kinds = (tabs: FileTabs | undefined) => tabs?.entries.map((tab) => tab.kind) ?? [];

  it("does nothing for the chat shown at start, before any open", () => {
    const { state, actions, reveal, render } = page({ chatKey: "owner:w" });
    render();
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    expect(state.tabs["owner:w"]).toBeUndefined();
  });

  it("adds and shows Campaign Home the first time, and opens the Sidecar then only", () => {
    const { state, actions, reveal, open } = page();
    open("owner:w");
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    expect(state.tabs["owner:w"]?.active).toBe(1);
    expect(reveal).toHaveBeenCalledOnce();
    // Opened again: the tab is shown, never a second one, and the Sidecar is left as it is.
    state.tabs["owner:w"] = updateFileTabs(state.tabs["owner:w"] as FileTabs, { type: "changes" });
    open("owner:w");
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home", "changes"]);
    expect(state.tabs["owner:w"]?.active).toBe(1);
    expect(reveal).toHaveBeenCalledOnce();
    expect(actions).toEqual([{ type: "campaign-home" }, { type: "campaign-home" }]);
  });

  it("shows the tab an agent already opened, without a second one", () => {
    const { state, reveal, open } = page();
    let tabs = updateFileTabs(emptyFileTabs(), { type: "campaign-home" });
    tabs = updateFileTabs(tabs, { type: "browse" });
    state.tabs["owner:w"] = tabs;
    open("owner:w");
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home", "explorer"]);
    expect(state.tabs["owner:w"]?.active).toBe(1);
    // That Sidecar has had one already, so it is not opened.
    expect(reveal).not.toHaveBeenCalled();
  });

  it("still opens the Sidecar on the first visit when an agent's open added the tab meanwhile", () => {
    const { state, reveal, open, render } = page({ home: "unknown" });
    open("owner:w");
    // An agent's open that waited for this chat adds the tab as it shows.
    state.tabs["owner:w"] = updateFileTabs(emptyFileTabs(), { type: "campaign-home" });
    state.tabs["owner:w"] = updateFileTabs(state.tabs["owner:w"], { type: "changes" });
    state.home = "live";
    render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home", "changes"]);
    expect(state.tabs["owner:w"]?.active).toBe(1);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("respects a Campaign Home tab the person closed", () => {
    const { state, actions, reveal, open } = page();
    open("owner:w");
    const tabs = state.tabs["owner:w"] as FileTabs;
    state.tabs["owner:w"] = updateFileTabs(tabs, { type: "close", id: 1 });
    open("assistant:a");
    open("owner:w");
    expect(kinds(state.tabs["owner:w"])).toEqual([]);
    expect(actions).toHaveLength(1);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("changes nothing on a switch back through a Main Tab Area tab", () => {
    const { state, actions, reveal, open } = page();
    open("owner:w", true);
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    open("owner:w");
    state.tabs["owner:w"] = updateFileTabs(state.tabs["owner:w"] as FileTabs, { type: "changes" });
    open("assistant:a");
    open("owner:w", true);
    // The person's choice of tab stands.
    expect(state.tabs["owner:w"]?.active).toBe(2);
    expect(actions).toHaveLength(1);
  });

  it("leaves every other chat's Sidecar as it is", () => {
    const { state, actions, reveal, open } = page();
    for (const key of ["assistant:a", "worker:r"]) open(key);
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    expect(state.tabs).toEqual({});
  });

  it("adds nothing for an archived campaign or a chat of none, and waits while it is unknown", () => {
    for (const home of ["archived", "none"] as const) {
      const { actions, reveal, open } = page({ home });
      open("owner:w");
      expect(actions).toEqual([]);
      expect(reveal).not.toHaveBeenCalled();
      runtime.current?.unmount();
    }
    const { state, actions, reveal, open, render } = page({ home: "unknown" });
    open("owner:w");
    expect(actions).toEqual([]);
    state.home = "live";
    render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("waits for the chat's Sidecar to be available, and drops the open once another chat shows", () => {
    const { state, actions, open, render } = page();
    state.onShow = false;
    open("owner:w");
    expect(actions).toEqual([]);
    state.onShow = true;
    render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    // An open still waiting is dropped when the chat on show changes without an open.
    state.hosted = false;
    open("owner:v");
    state.chatKey = "assistant:a";
    state.hosted = true;
    render();
    state.chatKey = "owner:v";
    render();
    expect(state.tabs["owner:v"]).toBeUndefined();
  });
});
