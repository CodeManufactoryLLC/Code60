import { describe, expect, it } from "vitest";
import type { CampaignHomeRequest } from "../../bridge/index.js";

import { CampaignHomeOpens, campaignChatKey, shownChatKey } from "./campaign-home-opens.js";

const request = (id: string, chat: CampaignHomeRequest["chat"]): CampaignHomeRequest => ({
  id,
  campaign: "w",
  chat,
});

describe("which chat an agent's open is for", () => {
  it("names a campaign's Work Owner, an assistant and a subagent apart", () => {
    expect(campaignChatKey(request("1", { kind: "owner" }))).toBe("owner:w");
    expect(campaignChatKey(request("1", { kind: "assistant", id: "a" }))).toBe("assistant:a");
    expect(campaignChatKey(request("1", { kind: "worker", id: "r" }))).toBe("worker:r");
  });

  it("names the chat on show the same way, and no chat outside a campaign", () => {
    expect(shownChatKey({ campaign: { id: "w" } }, undefined)).toBe("owner:w");
    expect(shownChatKey({ customAgentId: "a" }, undefined)).toBe("assistant:a");
    // A subagent's chat is named by its run, whichever chat started it.
    expect(shownChatKey({ campaign: { id: "w" } }, "r")).toBe("worker:r");
    expect(shownChatKey({}, undefined)).toBeUndefined();
    expect(shownChatKey(undefined, undefined)).toBeUndefined();
  });
});

describe("the page's record of agents' opens", () => {
  it("takes each request once, and knows a chat that already has the tab", () => {
    const opens = new CampaignHomeOpens();
    const first = request("1", { kind: "owner" });
    expect(opens.fresh([first])).toEqual([{ id: "1", key: "owner:w", already: false }]);
    expect(opens.fresh([first])).toEqual([]);
    opens.taken("owner:w", false);
    // Waiting for its chat to be shown: a second open finds the tab there already.
    expect(opens.fresh([first, request("2", { kind: "owner" })])).toEqual([
      { id: "2", key: "owner:w", already: true },
    ]);
  });

  it("adds the tab when its chat is on show, and opens the Sidecar only if it was then", () => {
    const opens = new CampaignHomeOpens();
    opens.taken("owner:w", true);
    opens.taken("worker:r", false);
    // Another chat is on show: nothing is added to it.
    expect(opens.settle("assistant:a", false)).toEqual({ add: false, reveal: false });
    expect(opens.settle("owner:w", false)).toEqual({ add: true, reveal: true });
    expect(opens.settle("owner:w", true)).toEqual({ add: false, reveal: false });
    // Shown later: the tab is added and selected, and the Sidecar is left as it is.
    expect(opens.settle("worker:r", false)).toEqual({ add: true, reveal: false });
  });

  it("forgets the tab when the person closes it", () => {
    const opens = new CampaignHomeOpens();
    opens.taken("owner:w", true);
    opens.settle("owner:w", false);
    opens.settle("owner:w", true);
    expect(opens.fresh([request("2", { kind: "owner" })])[0]?.already).toBe(true);
    opens.settle("owner:w", false);
    expect(opens.fresh([request("3", { kind: "owner" })])[0]?.already).toBe(false);
  });

  it("drops an open of a chat that turns out to belong to no campaign", () => {
    const opens = new CampaignHomeOpens();
    opens.taken("owner:w", true);
    opens.drop("owner:w");
    expect(opens.settle("owner:w", false)).toEqual({ add: false, reveal: false });
  });
});
