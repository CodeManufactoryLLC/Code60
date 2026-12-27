import { describe, expect, it, vi } from "vitest";
import {
  CAMPAIGN_HOME_REFUSALS,
  CAMPAIGN_HOME_RESULTS,
  CAMPAIGN_HOME_SERVER_NAME,
  CAMPAIGN_HOME_TOOL_NAME,
} from "../bridge/index.js";
import type { SessionResourceFactory } from "../core/index.js";
import { CampaignHomeTabs, type CampaignHomeTarget } from "./campaign-home-tabs.js";

type Context = Parameters<SessionResourceFactory>[0];

const OWNER: CampaignHomeTarget = { campaign: "w", chat: { kind: "owner" } };
const WORKER: CampaignHomeTarget = { campaign: "w", chat: { kind: "worker", id: "run-1" } };

function tabs(
  state: Record<string, "active" | "archived"> = { w: "active" },
  expose?: ConstructorParameters<typeof CampaignHomeTabs>[0]["expose"],
) {
  const changed = vi.fn();
  let giveUp: (() => void) | undefined;
  const home = new CampaignHomeTabs({
    state: (campaign) => state[campaign],
    changed,
    ...(expose ? { expose } : {}),
    // The wait for a page is ended by the test, never by elapsed time.
    wait: (expire) => {
      giveUp = expire;
      return () => {
        giveUp = undefined;
      };
    },
  });
  return { home, changed, state, giveUp: () => giveUp?.() };
}

const context = (runId: string): Context => ({
  runId,
  provider: "fixture",
  cwd: "/work",
  controls: { idle: () => false, canRestore: () => false, reconnect: async () => {} },
});

describe("an agent's open of the Campaign Home tab", () => {
  it("waits for the page, and says the tab was opened when the page had none", async () => {
    const { home, changed } = tabs();
    const result = home.open(OWNER, {});
    const [request] = home.requests();
    expect(request).toEqual({ id: expect.any(String), campaign: "w", chat: { kind: "owner" } });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(home.claim({ id: request?.id, already: false })).toBe(true);
    await expect(result).resolves.toBe(CAMPAIGN_HOME_RESULTS.opened);
    // Taken: the page is told once more, and the request is gone.
    expect(home.requests()).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("says the tab was already open when the page had one, with no limit on repeats", async () => {
    const { home } = tabs();
    for (let call = 0; call < 5; call++) {
      const result = home.open(WORKER, undefined);
      const [request] = home.requests();
      expect(request?.chat).toEqual({ kind: "worker", id: "run-1" });
      expect(home.claim({ id: request?.id, already: true })).toBe(true);
      await expect(result).resolves.toBe(CAMPAIGN_HOME_RESULTS.already);
    }
  });

  it("returns nothing Campaign Home shows", () => {
    const texts = [
      ...Object.values(CAMPAIGN_HOME_RESULTS),
      ...Object.values(CAMPAIGN_HOME_REFUSALS),
    ];
    expect(texts).toEqual([
      "Opened the Campaign Home tab beside this chat.",
      "The Campaign Home tab was already open beside this chat.",
      "The Campaign Home tab could not be shown: no Code60 window answered.",
      "Could not open Campaign Home. This chat belongs to no campaign.",
      "Could not open Campaign Home. This campaign is archived.",
      "Could not open Campaign Home. This tool takes no input.",
    ]);
  });

  it("says the tab could not be shown when no page takes it, and the request no longer stands", async () => {
    const { home, giveUp } = tabs();
    const result = home.open(OWNER, {});
    const [request] = home.requests();
    giveUp();
    await expect(result).resolves.toBe(CAMPAIGN_HOME_RESULTS.unshown);
    expect(home.requests()).toEqual([]);
    // A page that answers late is told the request does not stand, so it adds no tab.
    expect(home.claim({ id: request?.id, already: false })).toBe(false);
  });

  it("withdraws the request when the call is cancelled, so the page can take nothing", async () => {
    const { home, changed } = tabs();
    const cancel = new AbortController();
    const result = home.open(OWNER, {}, cancel.signal);
    const [request] = home.requests();
    expect(request).toBeDefined();
    cancel.abort();
    expect(home.requests()).toEqual([]);
    // The page is told the request is gone, and a late claim changes no tab.
    expect(changed).toHaveBeenCalledTimes(2);
    expect(home.claim({ id: request?.id, already: false })).toBe(false);
    await expect(result).resolves.toBe(CAMPAIGN_HOME_RESULTS.unshown);
    // A call cancelled before it starts asks the page for nothing at all.
    await expect(home.open(OWNER, {}, cancel.signal)).resolves.toBe(CAMPAIGN_HOME_RESULTS.unshown);
    expect(home.requests()).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("refuses a chat that belongs to no campaign, asking the page for nothing", async () => {
    const { home, changed } = tabs();
    await expect(home.open(undefined, {})).rejects.toThrow(CAMPAIGN_HOME_REFUSALS.none);
    // A campaign Code60 does not know is no campaign either.
    await expect(home.open({ ...OWNER, campaign: "gone" }, {})).rejects.toThrow(
      CAMPAIGN_HOME_REFUSALS.none,
    );
    expect(home.requests()).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("refuses an archived campaign, asking the page for nothing", async () => {
    const { home, changed } = tabs({ w: "archived" });
    await expect(home.open(OWNER, {})).rejects.toThrow(CAMPAIGN_HOME_REFUSALS.archived);
    expect(home.requests()).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("takes no input: nothing in a call can name a campaign or a chat", async () => {
    const { home, changed } = tabs();
    for (const args of [{ campaign: "other" }, { chat: "run-2" }, [], "w"])
      await expect(home.open(OWNER, args)).rejects.toThrow(CAMPAIGN_HOME_REFUSALS.input);
    expect(home.requests()).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("refuses a claim that is not a request's id and a yes or no", () => {
    const { home } = tabs();
    void home.open(OWNER, {});
    expect(() => home.claim({ id: "nope", already: false })).toThrow("Invalid Campaign Home");
    expect(() => home.claim({ id: home.requests()[0]?.id })).toThrow("Invalid Campaign Home");
    expect(home.requests()).toHaveLength(1);
  });
});

describe("the tool of a campaign's subagents", () => {
  function exposing() {
    const revoke = vi.fn(async () => {});
    const exposed: {
      id: string;
      tools: readonly Record<string, unknown>[];
      call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
    }[] = [];
    const expose = vi.fn(async (input: (typeof exposed)[number] & { owner: string }) => {
      exposed.push(input);
      return { descriptor: { name: input.id } as never, revoke };
    });
    return { expose, exposed, revoke };
  }

  it("is one tool with no input, offered only while the run belongs to a campaign", async () => {
    const { expose, exposed, revoke } = exposing();
    const { home } = tabs(undefined, () => expose);
    const factory = home.resources((runId) => (runId === "run-1" ? WORKER : undefined));
    const resources = await factory?.(context("run-1"));
    expect(resources?.servers).toHaveLength(1);
    expect(exposed[0]?.id).toBe(CAMPAIGN_HOME_SERVER_NAME);
    expect(exposed[0]?.tools).toEqual([
      expect.objectContaining({
        name: CAMPAIGN_HOME_TOOL_NAME,
        inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      }),
    ]);
    await resources?.close();
    expect(revoke).toHaveBeenCalledTimes(1);
    // A run of no campaign is offered no server at all.
    const none = await factory?.(context("run-2"));
    expect(none?.servers).toEqual([]);
    expect(expose).toHaveBeenCalledTimes(1);
    // Without a broker there is nothing to offer.
    expect(tabs().home.resources(() => WORKER)).toBeUndefined();
  });

  it("opens the tab of the calling run's own chat and returns the result as text", async () => {
    const { expose, exposed } = exposing();
    const { home } = tabs(undefined, () => expose);
    await home.resources(() => WORKER)?.(context("run-1"));
    const signal = new AbortController().signal;
    const result = exposed[0]?.call(CAMPAIGN_HOME_TOOL_NAME, {}, signal);
    const [request] = home.requests();
    expect(request).toMatchObject({ campaign: "w", chat: { kind: "worker", id: "run-1" } });
    home.claim({ id: request?.id, already: false });
    await expect(result).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_RESULTS.opened }],
      isError: false,
    });
  });

  it("withdraws what waits when the call is cancelled or the session's resources are closed", async () => {
    const { expose, exposed } = exposing();
    const { home } = tabs(undefined, () => expose);
    const resources = await home.resources(() => WORKER)?.(context("run-1"));
    const cancel = new AbortController();
    const cancelled = exposed[0]?.call(CAMPAIGN_HOME_TOOL_NAME, {}, cancel.signal);
    expect(home.requests()).toHaveLength(1);
    cancel.abort();
    expect(home.requests()).toEqual([]);
    await expect(cancelled).resolves.toMatchObject({ isError: false });

    // The session ends while its open waits: nothing is left for the page to claim.
    const waiting = exposed[0]?.call(CAMPAIGN_HOME_TOOL_NAME, {}, new AbortController().signal);
    const [request] = home.requests();
    await resources?.close();
    expect(home.requests()).toEqual([]);
    expect(home.claim({ id: request?.id, already: false })).toBe(false);
    await expect(waiting).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_RESULTS.unshown }],
      isError: false,
    });
    // Another session's waiting open is not touched by that.
    const other = await home.resources(() => WORKER)?.(context("run-2"));
    void exposed[1]?.call(CAMPAIGN_HOME_TOOL_NAME, {}, new AbortController().signal);
    await resources?.close();
    expect(home.requests()).toHaveLength(1);
    await other?.close();
    expect(home.requests()).toEqual([]);
  });

  it("answers a refusal as an error result, and refuses any other tool", async () => {
    const state: Record<string, "active" | "archived"> = { w: "active" };
    const { expose, exposed } = exposing();
    const { home } = tabs(state, () => expose);
    let target: CampaignHomeTarget | undefined = WORKER;
    await home.resources(() => target)?.(context("run-1"));
    const call = (name: string, args: Record<string, unknown> = {}) =>
      exposed[0]?.call(name, args, new AbortController().signal);
    state.w = "archived";
    await expect(call(CAMPAIGN_HOME_TOOL_NAME)).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_REFUSALS.archived }],
      isError: true,
    });
    state.w = "active";
    // The run stopped belonging to a campaign after its session started.
    target = undefined;
    await expect(call(CAMPAIGN_HOME_TOOL_NAME)).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_REFUSALS.none }],
      isError: true,
    });
    target = WORKER;
    await expect(call(CAMPAIGN_HOME_TOOL_NAME, { campaign: "other" })).resolves.toEqual({
      content: [{ type: "text", text: CAMPAIGN_HOME_REFUSALS.input }],
      isError: true,
    });
    await expect(call("code60_close_tab")).resolves.toMatchObject({ isError: true });
    expect(home.requests()).toEqual([]);
  });
});
