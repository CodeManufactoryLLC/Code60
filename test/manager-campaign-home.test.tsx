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
  managerHomeOptions,
  StripOpens,
  useManagerCampaignHome,
} from "../src/renderer/campaigns/campaign-home-opens.js";
import { useConversationOpens } from "../src/renderer/conversation-opens.js";
import {
  emptyFileTabs,
  type FileTabAction,
  type FileTabs,
  updateFileTabs,
} from "../src/renderer/file-tabs.js";

// Campaign Home beside the Campaign Manager's chat when the person opens that chat (R5).

afterEach(() => runtime.current?.unmount());

describe("useManagerCampaignHome", () => {
  /** Each chat's Sidecar key (`shownChatKey`), by the event key the page shows it by. */
  const keyOf = (chat: string | undefined) => chat?.replace("-", ":");
  function page(start: { chat?: string; home?: ManagerHome } = {}) {
    const state = {
      opens: 0,
      // The chat the last counted open is for; undefined for a worker's or an unknown one.
      opened: undefined as string | undefined,
      passive: false,
      // The chat on show, by its event key ("owner-w" is the Work Owner of campaign w).
      shown: start.chat,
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
        const key = keyOf(state.shown);
        useManagerCampaignHome({
          opens: state.opens,
          opened: state.opened,
          shown: state.shown,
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
    const open = (chat: string, passive = false) => {
      state.shown = chat;
      state.opened = chat;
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
    const { state, actions, reveal, render } = page({ chat: "owner-w" });
    render();
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    expect(state.tabs["owner:w"]).toBeUndefined();
  });

  it("adds and shows Campaign Home the first time, and opens the Sidecar then only", () => {
    const { state, actions, reveal, open } = page();
    open("owner-w");
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    expect(state.tabs["owner:w"]?.active).toBe(1);
    expect(reveal).toHaveBeenCalledOnce();
    // Opened again: the tab is shown, never a second one, and the Sidecar is left as it is.
    state.tabs["owner:w"] = updateFileTabs(state.tabs["owner:w"] as FileTabs, { type: "changes" });
    open("owner-w");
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
    open("owner-w");
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home", "explorer"]);
    expect(state.tabs["owner:w"]?.active).toBe(1);
    // That Sidecar has had one already, so it is not opened.
    expect(reveal).not.toHaveBeenCalled();
  });

  it("still opens the Sidecar on the first visit when an agent's open added the tab meanwhile", () => {
    const { state, reveal, open, render } = page({ home: "unknown" });
    open("owner-w");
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
    open("owner-w");
    const tabs = state.tabs["owner:w"] as FileTabs;
    state.tabs["owner:w"] = updateFileTabs(tabs, { type: "close", id: 1 });
    open("assistant-a");
    open("owner-w");
    expect(kinds(state.tabs["owner:w"])).toEqual([]);
    expect(actions).toHaveLength(1);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("changes nothing on a switch back through a Main Tab Area tab", () => {
    const { state, actions, reveal, open } = page();
    open("owner-w", true);
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    open("owner-w");
    state.tabs["owner:w"] = updateFileTabs(state.tabs["owner:w"] as FileTabs, { type: "changes" });
    open("assistant-a");
    open("owner-w", true);
    // The person's choice of tab stands.
    expect(state.tabs["owner:w"]?.active).toBe(2);
    expect(actions).toHaveLength(1);
  });

  it("leaves every other chat's Sidecar as it is", () => {
    const { state, actions, reveal, open } = page();
    for (const chat of ["assistant-a", "worker-r"]) open(chat);
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
    expect(state.tabs).toEqual({});
  });

  it("adds nothing for an archived campaign or a chat of none, and waits while it is unknown", () => {
    for (const home of ["archived", "none"] as const) {
      const { actions, reveal, open } = page({ home });
      open("owner-w");
      expect(actions).toEqual([]);
      expect(reveal).not.toHaveBeenCalled();
      runtime.current?.unmount();
    }
    const { state, actions, reveal, open, render } = page({ home: "unknown" });
    open("owner-w");
    expect(actions).toEqual([]);
    state.home = "live";
    render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("waits for the chat's Sidecar to be available, and drops the open once another chat shows", () => {
    const { state, actions, open, render } = page();
    state.onShow = false;
    open("owner-w");
    expect(actions).toEqual([]);
    state.onShow = true;
    render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    // An open still waiting is dropped when the chat on show changes without an open.
    state.hosted = false;
    open("owner-v");
    state.shown = "assistant-a";
    state.hosted = true;
    render();
    state.shown = "owner-v";
    render();
    expect(state.tabs["owner:v"]).toBeUndefined();
  });

  it("decides when the opened chat shows, also a render after the open is counted", () => {
    const { state, actions, reveal, render } = page({ chat: "owner-v" });
    // An open that loads its project first: counted while the last chat is still on show.
    state.opened = "owner-w";
    state.opens++;
    render();
    // Nothing happens to the chat still on show, also a Work Owner's.
    expect(actions).toEqual([]);
    expect(state.tabs["owner:v"]).toBeUndefined();
    state.shown = "owner-w";
    render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("counts the first visit when the chat's Sidecar holds no tabs yet as it shows", () => {
    const { state, reveal, open, render } = page();
    state.hosted = false;
    open("owner-w");
    expect(reveal).not.toHaveBeenCalled();
    state.hosted = true;
    render();
    expect(kinds(state.tabs["owner:w"])).toEqual(["campaign-home"]);
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("does nothing for an open of a worker's chat or of a chat it cannot name", () => {
    const { state, actions, reveal, render } = page({ chat: "owner-w" });
    state.opened = undefined;
    state.opens++;
    render();
    expect(actions).toEqual([]);
    expect(reveal).not.toHaveBeenCalled();
  });
});

describe("StripOpens", () => {
  it("marks the open a Main Tab Area tab asks for, once", async () => {
    const strip = new StripOpens();
    expect(strip.take()).toBe(false);
    await expect(strip.run(async () => true)).resolves.toBe(true);
    expect(strip.take()).toBe(true);
    expect(strip.take()).toBe(false);
  });

  it("leaves no mark when the tab's open fails, so the next open counts as the person's", async () => {
    const strip = new StripOpens();
    await expect(strip.run(async () => false)).resolves.toBe(false);
    expect(strip.take()).toBe(false);
    await expect(
      strip.run(async () => {
        throw new Error("gone");
      }),
    ).rejects.toThrow("gone");
    expect(strip.take()).toBe(false);
  });

  it("keeps a newer tab's mark when an older tab's open fails after it", async () => {
    const strip = new StripOpens();
    let fail: (opened: boolean) => void = () => {};
    const older = strip.run(() => new Promise<boolean>((resolve) => (fail = resolve)));
    const newer = strip.run(async () => true);
    await newer;
    fail(false);
    await older;
    expect(strip.take()).toBe(true);
  });

  it("feeds the hook: a failed tab open, then the header, still shows Campaign Home", async () => {
    const strip = new StripOpens();
    const tabs: Record<string, FileTabs> = {};
    const reveal = vi.fn();
    let opens = 0;
    let shown: string | undefined;
    const render = () => {
      for (let once = 0; once < 3; once++)
        runtime.current?.render(() =>
          useManagerCampaignHome({
            opens,
            opened: shown,
            shown,
            passive: () => strip.take(),
            chatKey: shown && "owner:w",
            home: "live",
            onShow: true,
            tabs: shown ? (tabs["owner:w"] ?? emptyFileTabs()) : undefined,
            add: (action) => {
              tabs["owner:w"] = updateFileTabs(tabs["owner:w"] ?? emptyFileTabs(), action);
            },
            reveal,
          }),
        );
    };
    render();
    await strip.run(async () => false);
    shown = "owner-w";
    opens++;
    render();
    expect(tabs["owner:w"]?.entries.map((tab) => tab.kind)).toEqual(["campaign-home"]);
    expect(reveal).toHaveBeenCalledOnce();
  });
});

describe("managerHomeOptions", () => {
  it("names the chat on show as the window does, and maps what is known of its campaign", () => {
    const add = vi.fn();
    const reveal = vi.fn();
    const strip = new StripOpens();
    const base = {
      opens: 3,
      opened: "chat-1",
      workerId: undefined,
      chat: { kind: "project", conversationId: "c1", id: "chat-1" } as never,
      chatKey: "owner:w",
      sidecarHome: { campaign: "w", archived: false } as const,
      onShow: true,
      tabs: emptyFileTabs(),
      host: { add },
      strip,
      onReveal: reveal,
    };
    const options = managerHomeOptions(base);
    expect(options).toMatchObject({ opens: 3, opened: "chat-1", chatKey: "owner:w", home: "live" });
    expect(options.shown).toEqual(expect.any(String));
    options.add({ type: "campaign-home" });
    expect(add).toHaveBeenCalledWith({ type: "campaign-home" });
    options.reveal();
    expect(reveal).toHaveBeenCalledWith(true);
    expect(options.passive()).toBe(false);
    expect(managerHomeOptions({ ...base, workerId: "r" }).shown).toBeUndefined();
    expect(managerHomeOptions({ ...base, chat: undefined }).shown).toBeUndefined();
    const archived = { campaign: "w", archived: true } as const;
    expect(managerHomeOptions({ ...base, sidecarHome: archived }).home).toBe("archived");
    for (const home of ["unknown", "none"] as const)
      expect(managerHomeOptions({ ...base, sidecarHome: home }).home).toBe(home);
    // No Sidecar host: adding does nothing.
    managerHomeOptions({ ...base, host: undefined }).add({ type: "campaign-home" });
    expect(add).toHaveBeenCalledOnce();
  });
});

describe("useConversationOpens", () => {
  it("counts every open, with the chat a shown one is for", () => {
    const shownChats: (string | undefined)[] = [];
    const show = (key: string | undefined) => shownChats.push(key);
    const read = () =>
      runtime.current?.render(() => useConversationOpens(show)) as ReturnType<
        typeof useConversationOpens
      >;
    const start = read();
    expect(start).toMatchObject({ opens: 0, openedChat: undefined });
    start.showChat("chat-1");
    expect(read()).toMatchObject({ opens: 1, openedChat: "chat-1" });
    expect(shownChats).toEqual(["chat-1"]);
    // A worker's chat counts as an open of no named chat.
    read().countOpen();
    expect(read()).toMatchObject({ opens: 2, openedChat: undefined });
  });
});
