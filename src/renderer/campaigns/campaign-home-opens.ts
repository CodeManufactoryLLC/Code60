import { useEffect, useReducer, useRef, useState } from "react";
import type {
  ApplicationClient,
  CampaignHomeRequest,
  OrchestrationChat,
} from "../../bridge/index.js";
import { shownChatKey as windowChatKey } from "../chats.js";
import { campaignHomeTab, type FileTabAction, type FileTabs } from "../file-tabs.js";

/** What the Campaign Home tab of the Campaign Manager's chat stands on: its campaign, as known. */
export type ManagerHome = "unknown" | "none" | "archived" | "live";

/**
 * What the person's open of the Campaign Manager's chat does to its Sidecar: a Sidecar that has
 * never had Campaign Home gets it, shown, and the Sidecar opens for that chat alone; one that has
 * it shows it; one whose tab the person closed is left alone.
 */
function managerHomeStep(tabs: FileTabs): "add" | "select" | "none" {
  if (!tabs.campaignHomeOpened) return "add";
  return campaignHomeTab(tabs) ? "select" : "none";
}

/**
 * Campaign Home beside the Campaign Manager's chat (the Work Owner's) when the person opens that
 * chat: from its campaign's header, a Campaign Home link, search or Relay, anything that counts
 * an open of a conversation. A switch back through a Main Tab Area tab (`passive`) changes
 * nothing. The open waits for the chat it was counted for (`opened`) to show, which can be a
 * render or more later (a project loaded first, a new Work Owner chat), then for that chat's
 * Sidecar to hold a tab and its campaign to be known. It is dropped as soon as a chat other than
 * that one and the one on show as it was counted shows (counted over a worker's chat, the chat
 * held on screen next stands in for that one), by a later open, or when the campaign is
 * archived or the chat is not a Work Owner's. Every other chat is left as it is.
 */
export function useManagerCampaignHome(options: {
  /** Goes up at every open of a conversation, also of the one already shown. */
  opens: number;
  /** The chat the last counted open is for, by its event key; undefined for a worker's chat. */
  opened: string | undefined;
  /** The chat on show, by the same key. */
  shown: string | undefined;
  /** The open just counted came from the Main Tab Area's tabs. */
  passive: boolean;
  /** The Sidecar key of the chat on show (`shownChatKey`). */
  chatKey: string | undefined;
  home: ManagerHome;
  /** That chat is on show with its Sidecar available. */
  onShow: boolean;
  /** Its Sidecar tabs; undefined while it has no Sidecar to hold a tab. */
  tabs: FileTabs | undefined;
  /** Changes its Sidecar tabs without opening the Sidecar. */
  add(action: FileTabAction): void;
  /** Opens the Sidecar for the chat on show alone. */
  reveal(): void;
}): void {
  const { opens, shown, chatKey, home, onShow, tabs } = options;
  const live = useRef(options);
  live.current = options;
  const counted = useRef(opens);
  // The open still to settle: the chat it is for, the chat on show as it was counted (or held on
  // screen just after, when a worker's chat was on show), whether its
  // chat has shown since, and whether its Sidecar had never had Campaign Home when it first showed
  // with tabs (so a tab an agent's open adds meanwhile still counts as the first visit).
  const pending = useRef<{
    target: string | undefined;
    from: string | undefined;
    seen: boolean;
    first?: boolean;
  }>(undefined);
  const [taken, took] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (counted.current === opens) return;
    counted.current = opens;
    const now = live.current;
    pending.current = now.passive
      ? undefined
      : { target: now.opened, from: now.shown, seen: false };
    took();
  }, [opens]);
  useEffect(() => {
    void taken;
    const open = pending.current;
    if (!open) return;
    const drop = () => {
      pending.current = undefined;
    };
    if (open.target === undefined) return drop();
    if (shown !== open.target) {
      // Counted while no named chat was on show (a worker's): the first chat to show is the one
      // the page holds on screen until the opened chat is listed, so it stands in for that.
      if (open.from === undefined && !open.seen) open.from = shown;
      // Another chat showed before (or after) the one it is for: it can never fire later.
      else if (open.seen || shown !== open.from) drop();
      return;
    }
    open.seen = true;
    if (open.first === undefined && tabs) open.first = !tabs.campaignHomeOpened;
    if (!chatKey?.startsWith("owner:") || home === "none" || home === "archived") return drop();
    if (home !== "live" || !onShow || !tabs) return;
    drop();
    const step = managerHomeStep(tabs);
    if (step === "none") return;
    live.current.add({ type: "campaign-home" });
    if (step === "add" || open.first) live.current.reveal();
  }, [taken, shown, chatKey, home, onShow, tabs]);
}

/**
 * What the chat workspace gives `useManagerCampaignHome`: the chat on show named as the window
 * names it (`showChat`), what is known of its campaign, and its Sidecar's own actions.
 */
export function managerHomeOptions(context: {
  opens: number;
  opened: string | undefined;
  /** That open came from the Main Tab Area's tabs. */
  passive: boolean;
  workerId: string | undefined;
  chat: OrchestrationChat | undefined;
  chatKey: string | undefined;
  sidecarHome: "unknown" | "none" | { campaign: string; archived: boolean };
  onShow: boolean;
  tabs: FileTabs | undefined;
  host: { add(action: FileTabAction): void } | undefined;
  /** Opens the Sidecar for this chat alone, by its Sidecar key, leaving other chats' as they are. */
  onReveal: ((key: string) => void) | undefined;
}): Parameters<typeof useManagerCampaignHome>[0] {
  const { sidecarHome, host, onReveal } = context;
  return {
    opens: context.opens,
    opened: context.opened,
    shown: context.workerId || !context.chat ? undefined : windowChatKey(context.chat),
    passive: context.passive,
    chatKey: context.chatKey,
    home:
      typeof sidecarHome === "object" ? (sidecarHome.archived ? "archived" : "live") : sidecarHome,
    onShow: context.onShow,
    tabs: context.tabs,
    add: (action) => host?.add(action),
    reveal: () => {
      if (context.chatKey) onReveal?.(context.chatKey);
    },
  };
}

/**
 * How an agent's open (`code60_open_campaign_home`) opens a closed Sidecar: for the agent's own
 * chat alone, by its Sidecar key, as the first visit of the Campaign Manager's chat does, so every
 * other chat keeps the Sidecar as the person left it (R5.5). `useCampaignHomeOpens` asks only
 * while that chat is on show; an open for a chat not on show adds its tab when the person next
 * shows it, and opens nothing.
 */
export const agentHomeReveal =
  (chatKey: string | undefined, onReveal: ((key: string) => void) | undefined) => () => {
    if (chatKey) onReveal?.(chatKey);
  };

/**
 * The chat an agent's open is for, as one key: a campaign has one Work Owner, and an assistant or
 * a subagent is known by its own id whichever chat is on show.
 */
export function campaignChatKey({ campaign, chat }: CampaignHomeRequest): string {
  return chat.kind === "owner" ? `owner:${campaign}` : `${chat.kind}:${chat.id}`;
}

/** The same key for the chat on show; undefined for a chat no campaign agent can be. */
export function shownChatKey(
  chat: Pick<OrchestrationChat, "campaign" | "customAgentId"> | undefined,
  workerId: string | undefined,
): string | undefined {
  if (workerId) return `worker:${workerId}`;
  if (chat?.customAgentId) return `assistant:${chat.customAgentId}`;
  return chat?.campaign?.id ? `owner:${chat.campaign.id}` : undefined;
}

/**
 * What the page keeps of agents' opens. A chat's Sidecar tabs can only be changed while the chat
 * is on show, so an open for another chat waits here, by the chat's key, and is added when the
 * person next shows that chat. Nothing here outlives the page.
 */
export class CampaignHomeOpens {
  /** Requests already asked about, so a later summary does not ask again. */
  private seen = new Set<string>();
  /** Chats whose tab is still to be added, with whether to open the Sidecar then. */
  private readonly waiting = new Map<string, boolean>();
  /** Chats last seen with a Campaign Home tab. */
  private readonly open = new Set<string>();

  /** The requests not asked about yet, each with whether its chat has the tab already. */
  fresh(requests: readonly CampaignHomeRequest[]): { id: string; key: string; already: boolean }[] {
    const before = this.seen;
    this.seen = new Set(requests.map(({ id }) => id));
    return requests
      .filter(({ id }) => !before.has(id))
      .map((request) => {
        const key = campaignChatKey(request);
        return { id: request.id, key, already: this.waiting.has(key) || this.open.has(key) };
      });
  }

  /** Code60 said the request stands: its chat gets the tab. `reveal` opens its closed Sidecar. */
  taken(key: string, reveal: boolean): void {
    this.waiting.set(key, reveal || this.waiting.get(key) === true);
  }

  /** The chat turned out to belong to no campaign: it gets no tab. */
  drop(key: string | undefined): void {
    if (key === undefined) return;
    this.waiting.delete(key);
    this.open.delete(key);
  }

  /** What to do for the chat on show, whose Sidecar has a Campaign Home tab or not. */
  settle(key: string | undefined, hasTab: boolean): { add: boolean; reveal: boolean } {
    if (key === undefined) return { add: false, reveal: false };
    const reveal = this.waiting.get(key);
    if (reveal !== undefined) {
      this.waiting.delete(key);
      this.open.add(key);
      return { add: true, reveal };
    }
    if (hasTab) this.open.add(key);
    else this.open.delete(key);
    return { add: false, reveal: false };
  }
}

/**
 * Takes agents' opens of the Campaign Home tab. Each request is claimed from Code60 first; only
 * one that still stands changes a tab. The tab is added to and selected in the Sidecar of the
 * agent's own chat alone: now when that chat is the one on show, else when it next is. A closed
 * Sidecar is opened, for that chat alone (`agentHomeReveal`), only when the chat was on show as
 * the request was taken. Nothing is focused and no chat, page or window is opened.
 *
 * It also closes the Campaign Home tab of a chat that stops belonging to a campaign (`stray`),
 * leaving that chat's other tabs, and drops any open still waiting for it.
 */
export function useCampaignHomeOpens(options: {
  api: Pick<ApplicationClient, "claimCampaignHome">;
  requests: readonly CampaignHomeRequest[] | undefined;
  /** The key of the selected chat. */
  chatKey: string | undefined;
  /** That chat is on show with its Sidecar available, not under a page, Home or a document. */
  onShow: boolean;
  /** The selected chat's Sidecar tabs; undefined while it has no Sidecar to hold a tab. */
  tabs: FileTabs | undefined;
  /** Changes the selected chat's Sidecar tabs without opening the Sidecar. */
  add(action: FileTabAction): void;
  /** Opens the Sidecar for the selected chat alone. */
  reveal(): void;
  /** The selected chat is known to belong to no campaign. */
  stray: boolean;
  /** Closes one of the selected chat's Sidecar tabs, by the rules of any tab. */
  close(id: number): void;
}): void {
  const { api, requests, chatKey, tabs, stray } = options;
  const [opens] = useState(() => new CampaignHomeOpens());
  const [taken, took] = useReducer((count: number) => count + 1, 0);
  const live = useRef(options);
  live.current = options;
  useEffect(() => {
    for (const { id, key, already } of opens.fresh(requests ?? [])) {
      void api
        .claimCampaignHome?.({ id, already })
        .then((stands) => {
          if (!stands) return;
          const now = live.current;
          // The chat on show left its campaign while Code60 answered: it gets no tab, which
          // would only be closed again at the next render.
          if (now.stray && now.chatKey === key) return;
          opens.taken(key, now.onShow && now.chatKey === key);
          took();
        })
        // Code60 could not be reached: it gives the request up, and no tab changes.
        .catch(() => {});
    }
  }, [api, opens, requests]);
  const homeTab = tabs && campaignHomeTab(tabs)?.id;
  const hasTab = tabs ? homeTab !== undefined : undefined;
  // Before the tab is added below, so an open for a chat of no campaign never shows.
  useEffect(() => {
    if (!stray) return;
    opens.drop(chatKey);
    if (homeTab !== undefined) live.current.close(homeTab);
  }, [opens, stray, chatKey, homeTab]);
  useEffect(() => {
    void taken;
    if (hasTab === undefined) return;
    const { add, reveal } = opens.settle(chatKey, hasTab);
    if (!add) return;
    live.current.add({ type: "campaign-home" });
    if (reveal) live.current.reveal();
  }, [opens, chatKey, hasTab, taken]);
}
