import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type {
  CustomAgentSummary,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
} from "../bridge/index.js";
import CarbonChatHistory, {
  type CarbonChatHistoryProps,
  historyRowProps,
} from "./carbon-chat-history.js";
import { buildChatHistorySections, filterChatHistoryItems } from "./chat-history-model.js";
import type { NavigationActions } from "./navigation-actions.js";

// Carbon's history web components need a DOM, which renderer unit tests do not have. Plain
// stand-ins keep each item's props in the tree; the browser journey covers the real elements.
const historyStub = vi.hoisted(() => {
  const named = (name: string) =>
    Object.assign((props: { children?: unknown }) => props.children ?? null, {
      displayName: name,
    });
  return {
    HistoryContent: named("HistoryContent"),
    HistoryHeader: named("HistoryHeader"),
    HistoryPanel: named("HistoryPanel"),
    HistoryPanelItem: named("HistoryPanelItem"),
    HistoryPanelItems: named("HistoryPanelItems"),
    HistoryPanelMenu: named("HistoryPanelMenu"),
    HistorySearchItem: named("HistorySearchItem"),
    HistoryShell: named("HistoryShell"),
    HistoryToolbar: named("HistoryToolbar"),
  };
});
vi.mock("@carbon/ai-chat-components/es/react/history/index.js", () => historyStub);

// Calls the component as a function with stand-in hooks so a search can be typed into the
// toolbar and the next render read back, without a DOM.
const hookState = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const index = hookState.index++;
    if (!(index in hookState.slots)) hookState.slots[index] = initial;
    return [
      hookState.slots[index],
      (value: unknown) => {
        hookState.slots[index] = value;
      },
    ];
  },
  useMemo: (compute: () => unknown) => {
    hookState.index++;
    return compute();
  },
  useContext: () => ({ register: () => () => {} }),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: (current: unknown) => ({ current }),
}));

const projectA: OpenProject = {
  id: "proj-a",
  path: "/work/alpha",
  active: true,
  chatIds: ["chat-1"],
  workerIds: ["worker-1", "worker-finished"],
};
const projectB: OpenProject = {
  id: "proj-b",
  path: "/work/beta",
  active: false,
  chatIds: [],
  workerIds: [],
};
const customAgents: CustomAgentSummary[] = [
  { id: "agent-1", name: "Reviewer", revision: 1, archived: false },
  { id: "agent-2", name: "Planner", revision: 1, archived: false },
  { id: "agent-archived", name: "Retired", revision: 1, archived: true },
];
const chats = [
  {
    kind: "relay",
    conversationId: "relay-1",
    workers: ["relay-worker"],
    workerLabels: { "relay-worker": "Triage" },
  },
  {
    kind: "relay",
    customAgentId: "agent-1",
    conversationId: "custom-conv-1",
    title: "Reviewer",
    run: { id: "custom-run-1", agent: "claude", status: "idle", turns: 1, pending: [] },
    workers: [],
  },
  {
    kind: "project",
    projectId: "proj-a",
    title: "API refactor",
    run: {
      id: "chat-1",
      agent: "claude",
      status: "idle",
      turns: 2,
      pending: [{ id: "p1", runId: "chat-1", toolCallId: "t1", kind: "execute", title: "Run" }],
    },
    workers: ["worker-1"],
    workerLabels: { "worker-1": "Backend worker" },
  },
] as unknown as OrchestrationChat[];
const runs = [
  {
    record: { id: "relay-worker", agent: "claude", status: "running" },
    relay: { conversationId: "relay-1" },
  },
  { record: { id: "worker-1", agent: "codex", status: "running" } },
  { record: { id: "worker-finished", agent: "codex", status: "finished" } },
] as unknown as DesktopRun[];

describe("chat history model", () => {
  it("groups Relay, Custom Assistants, Project chats, and workers in order", () => {
    const sections = buildChatHistorySections({
      chats,
      runs,
      loadedProjects: [projectA, projectB],
      customAgents,
      selectedId: "chat-1",
      chatOpen: true,
      database: "/db.sqlite",
      pending: false,
      unreadById: { "relay-1": true },
    });

    expect(sections.map((section) => section.title)).toEqual([
      "Relay",
      "Custom Assistants",
      "alpha",
      "beta",
    ]);

    expect(sections[0]?.items.map((item) => [item.id, item.label, item.kind])).toEqual([
      ["relay-1", "Relay", "relay"],
      ["relay-worker", "↳ Triage", "worker"],
    ]);

    expect(sections[1]?.items.map((item) => [item.id, item.label, item.target])).toEqual([
      ["custom-agent:agent-2", "Planner", { kind: "custom-agent", id: "agent-2" }],
      ["custom-run-1", "Reviewer", { kind: "conversation", id: "custom-run-1" }],
    ]);

    expect(
      sections[2]?.items.map((item) => ({
        id: item.id,
        label: item.label,
        selected: item.selected,
        canManage: item.canManage,
      })),
    ).toEqual([
      { id: "chat-1", label: "API refactor (1 waiting)", selected: true, canManage: true },
      { id: "worker-1", label: "↳ Backend worker", selected: false, canManage: false },
    ]);

    expect(sections[3]?.items).toEqual([
      expect.objectContaining({
        id: "new-session:proj-b",
        label: "New Session",
        kind: "new-project-session",
        target: { kind: "new-session", projectId: "proj-b" },
      }),
    ]);
  });

  it("carries each conversation's own provider for its history logo", () => {
    const sections = buildChatHistorySections({
      chats,
      runs,
      loadedProjects: [projectA, projectB],
      customAgents,
      selectedId: undefined,
      chatOpen: false,
      database: "/db.sqlite",
      pending: false,
    });

    expect(
      sections.flatMap((section) => section.items.map((item) => [item.id, item.agent])),
    ).toEqual([
      // Relay has no run snapshot yet, so it has no provider mark.
      ["relay-1", undefined],
      ["relay-worker", "claude"],
      ["custom-agent:agent-2", undefined],
      ["custom-run-1", "claude"],
      ["chat-1", "claude"],
      ["worker-1", "codex"],
      ["new-session:proj-b", undefined],
    ]);
  });

  it("marks conversations whose run is starting or taking a turn as working", () => {
    const withStatus = (status: string) =>
      chats.map((chat) =>
        chat.projectId === "proj-a" && chat.run ? { ...chat, run: { ...chat.run, status } } : chat,
      ) as OrchestrationChat[];
    const working = (status: string) =>
      Object.fromEntries(
        buildChatHistorySections({
          chats: withStatus(status),
          runs,
          loadedProjects: [projectA, projectB],
          customAgents,
          selectedId: undefined,
          chatOpen: false,
          database: "/db.sqlite",
          pending: false,
        }).flatMap((section) => section.items.map((item) => [item.id, item.working])),
      );

    // Idle chats are not working; live workers report from their run record.
    expect(working("idle")).toEqual({
      "relay-1": false,
      "relay-worker": true,
      "custom-agent:agent-2": false,
      "custom-run-1": false,
      "chat-1": false,
      "worker-1": true,
      "new-session:proj-b": false,
    });
    expect(working("running")["chat-1"]).toBe(true);
    expect(working("queued")["chat-1"]).toBe(true);
    // Waiting on an approval is shown by the "waiting" count, not the spinner.
    expect(working("waiting")["chat-1"]).toBe(false);
    expect(working("finished")["chat-1"]).toBe(false);
  });

  it("filters across Relay, Custom Assistants, project chats, project names, and workers", () => {
    const sections = buildChatHistorySections({
      chats,
      runs,
      loadedProjects: [projectA, projectB],
      customAgents,
      selectedId: "relay-1",
      chatOpen: true,
      database: "/db.sqlite",
      pending: false,
    });

    expect(filterChatHistoryItems(sections, "   ")).toEqual([]);
    expect(filterChatHistoryItems(sections, "alpha").map((item) => item.id)).toEqual([
      "chat-1",
      "worker-1",
    ]);
    expect(filterChatHistoryItems(sections, "planner").map((item) => item.id)).toEqual([
      "custom-agent:agent-2",
    ]);
    expect(filterChatHistoryItems(sections, "triage").map((item) => item.id)).toEqual([
      "relay-worker",
    ]);
    // Placeholder "New Session" rows are excluded from search matches.
    expect(filterChatHistoryItems(sections, "beta")).toEqual([]);
  });

  it("disables database-dependent project rows while keeping Relay and Custom Assistants enabled", () => {
    const sections = buildChatHistorySections({
      chats,
      runs,
      loadedProjects: [projectA],
      customAgents,
      selectedId: "relay-1",
      chatOpen: true,
      database: null,
      pending: false,
    });

    expect(sections[0]?.items.every((item) => !item.disabled)).toBe(true);
    expect(sections[1]?.items.every((item) => !item.disabled)).toBe(true);
    expect(sections[2]?.items.every((item) => item.disabled && !item.canManage)).toBe(true);
  });
});

describe("chat history assistants", () => {
  const build = (manageAssistants: boolean, agents = customAgents) =>
    buildChatHistorySections({
      chats,
      runs,
      loadedProjects: [],
      customAgents: agents,
      selectedId: undefined,
      chatOpen: false,
      database: "/db.sqlite",
      pending: false,
      manageAssistants,
    });

  it("names each assistant's row with its assistant, but not its workers", () => {
    const section = build(false).find((entry) => entry.kind === "custom-agents");
    expect(section?.items.map((item) => [item.id, item.assistant])).toEqual([
      ["custom-agent:agent-2", { id: "agent-2", revision: 1, archived: false }],
      ["custom-run-1", { id: "agent-1", revision: 1, archived: false }],
    ]);
  });

  it("never lists archived assistants: only Settings, Archive does (REQ-016)", () => {
    for (const manage of [false, true]) {
      const ids = build(manage).flatMap((section) => section.items.map((item) => item.id));
      expect(ids).not.toContain("custom-agent:agent-archived");
      expect(build(manage).map((section) => section.title)).not.toContain("Archived Assistants");
    }
  });

  it("keeps the assistants group, for New Assistant, while there are none", () => {
    expect(build(false, []).map((section) => section.kind)).not.toContain("custom-agents");
    const section = build(true, []).find((entry) => entry.kind === "custom-agents");
    expect(section).toMatchObject({ title: "Custom Assistants", items: [] });
  });
});

function elements(node: ReactNode, out: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, out);
  } else if (isValidElement<Record<string, unknown>>(node)) {
    out.push(node);
    elements(node.props.children as ReactNode, out);
  }
  return out;
}

function historyItems(tree: ReactNode, component: "HistoryPanelItem" | "HistorySearchItem") {
  const stub = historyStub[component];
  return new Map(
    elements(tree)
      .filter((element) => element.type === stub)
      .map((element) => {
        const id = String(element.props["data-conversation-id"] ?? element.props.id);
        return [id, element.props] as const;
      }),
  );
}

describe("Carbon chat history", () => {
  // Give Relay a run so its orchestrator row has a provider to show.
  const relayRun = { id: "relay-1", agent: "claude", status: "idle", turns: 1, pending: [] };
  const sections = buildChatHistorySections({
    chats: chats.map((chat, index) =>
      index === 0 ? ({ ...chat, run: relayRun } as unknown as OrchestrationChat) : chat,
    ),
    runs,
    loadedProjects: [projectA],
    customAgents,
    selectedId: "relay-1",
    chatOpen: true,
    database: "default",
    pending: false,
  });
  const props: CarbonChatHistoryProps = {
    sections,
    collapsedGroups: new Set(),
    loadedProjects: [projectA],
    database: "default",
    navigation: { pending: false, error: "" } as unknown as NavigationActions,
    onOpenProject: () => {},
    onConnectDatabase: () => {},
  };
  const render = () => {
    hookState.index = 0;
    return CarbonChatHistory(props) as ReactNode;
  };

  it("starts with the toolbar on Chats and only offers a close action for collapsible history", () => {
    hookState.slots = [];
    const fixed = elements(render());
    expect(fixed.some((element) => element.type === historyStub.HistoryHeader)).toBe(false);
    expect(fixed.some((element) => element.type === historyStub.HistoryToolbar)).toBe(true);

    const onClose = vi.fn();
    hookState.index = 0;
    const collapsible = elements(CarbonChatHistory({ ...props, onClose }));
    expect(
      collapsible.find((element) => element.type === historyStub.HistoryHeader)?.props,
    ).toMatchObject({ showCloseAction: true, onClose });
  });

  it("paints the provider mark on orchestrator rows only in the history list", () => {
    hookState.slots = [];
    const items = historyItems(render(), "HistoryPanelItem");

    expect(items.get("relay-1")?.["data-agent"]).toBe("claude");
    expect(items.get("custom-run-1")?.["data-agent"]).toBe("claude");
    expect(items.get("chat-1")?.["data-agent"]).toBe("claude");
    expect(items.get("chat-1")?.style).toHaveProperty("--chat-history-agent-logo");
    for (const worker of ["relay-worker", "worker-1"]) {
      expect(items.get(worker)).toBeDefined();
      expect(items.get(worker)).not.toHaveProperty("data-agent");
      expect(items.get(worker)).not.toHaveProperty("style");
      // The working ring still spins in the worker's empty gutter.
      expect(items.get(worker)?.["data-working"]).toBe("");
    }
  });

  it("shows an unread chat's dot in the history but never on its search result", () => {
    const open = vi.fn();
    const unreadProps: CarbonChatHistoryProps = {
      ...props,
      sections: sections.map((section) => ({
        ...section,
        items: section.items.map((item) =>
          item.id === "chat-1" ? { ...item, unread: true } : item,
        ),
      })),
      navigation: { pending: false, error: "", open } as unknown as NavigationActions,
    };
    const draw = () => {
      hookState.index = 0;
      return CarbonChatHistory(unreadProps) as ReactNode;
    };
    hookState.slots = [];
    expect(historyItems(draw(), "HistoryPanelItem").get("chat-1")).toHaveProperty("data-unread");
    const toolbar = elements(draw()).find((element) => element.type === historyStub.HistoryToolbar);
    const onSearchInput = toolbar?.props.onSearchInput as (event: Event) => void;
    onSearchInput(new CustomEvent("input", { detail: { value: "API" } }));
    const results = historyItems(draw(), "HistorySearchItem");
    const result = results.get("chat-1");
    expect(result).toBeDefined();
    for (const row of results.values()) {
      expect(row).not.toHaveProperty("data-unread");
      expect(String(row["data-tooltip"] ?? "")).not.toContain("Unread");
    }
    // Choosing the result opens the chat the same way a row does; opening it clears the dot.
    if (!result) throw new Error("no search result");
    (result.onSelected as () => void)();
    expect(open).toHaveBeenCalledWith({ kind: "conversation", id: "chat-1" }, undefined);
  });

  it("paints the provider mark on orchestrator rows only in search results", () => {
    hookState.slots = [];
    const toolbar = elements(render()).find(
      (element) => element.type === historyStub.HistoryToolbar,
    );
    const onSearchInput = toolbar?.props.onSearchInput as (event: Event) => void;
    onSearchInput(new CustomEvent("input", { detail: { value: "r" } }));
    const items = historyItems(render(), "HistorySearchItem");

    expect(items.get("chat-1")?.["data-agent"]).toBe("claude");
    expect(items.get("relay-1")?.["data-agent"]).toBe("claude");
    for (const worker of ["relay-worker", "worker-1"]) {
      expect(items.get(worker)).toBeDefined();
      expect(items.get(worker)).not.toHaveProperty("data-agent");
      expect(items.get(worker)).not.toHaveProperty("style");
      expect(items.get(worker)?.["data-working"]).toBe("");
    }
  });

  it("replaces provider marks with origami handle icons and hover tooltips for project chats and workers", () => {
    hookState.slots = [];
    const chatHandle = { name: "humble-dragonfly", animal: "dragonfly", color: "red" } as const;
    const workerHandle = { name: "calm-fox", animal: "fox", color: "blue" } as const;
    const relayWorkerHandle = { name: "wise-swan", animal: "swan", color: "green" } as const;
    const handleSections = buildChatHistorySections({
      chats: chats.map((chat, index) => {
        if (index === 0) return { ...chat, run: relayRun } as unknown as OrchestrationChat;
        if (chat.run?.id === "chat-1")
          return { ...chat, handle: chatHandle } as unknown as OrchestrationChat;
        return chat;
      }),
      runs: runs.map((run) => {
        if (run.record.id === "worker-1")
          return { ...run, record: { ...run.record, handle: workerHandle } };
        if (run.record.id === "relay-worker")
          return { ...run, record: { ...run.record, handle: relayWorkerHandle } };
        return run;
      }),
      loadedProjects: [projectA],
      customAgents,
      selectedId: "relay-1",
      chatOpen: true,
      database: "default",
      pending: false,
    });
    hookState.index = 0;
    const items = historyItems(
      CarbonChatHistory({ ...props, sections: handleSections }) as ReactNode,
      "HistoryPanelItem",
    );

    // Relay keeps its provider logo and no handle tooltip; Custom Assistants without a handle also keep provider logos.
    expect(items.get("relay-1")?.["data-agent"]).toBe("claude");
    expect(items.get("relay-1")).not.toHaveProperty("data-handle-icon");
    // Its tooltip names only what it does: it waits on its running worker.
    expect(items.get("relay-1")?.["data-tooltip"]).toBe("Monitoring 1 agent");
    expect(items.get("custom-run-1")?.["data-agent"]).toBe("claude");
    expect(items.get("custom-run-1")).not.toHaveProperty("data-handle-icon");

    // Custom Assistants with a handle replace their provider logo with their non-animal origami icon and tooltip.
    const assistantHandle = {
      name: "nimble-paper-plane",
      shape: "paper-plane",
      color: "blue",
    } as const;
    const withAssistantHandle = buildChatHistorySections({
      chats: chats.map((chat, index) =>
        index === 0 ? ({ ...chat, run: relayRun } as unknown as OrchestrationChat) : chat,
      ),
      runs,
      loadedProjects: [projectA],
      customAgents: customAgents.map((agent) =>
        agent.id === "agent-1" ? { ...agent, handle: assistantHandle } : agent,
      ),
      selectedId: "relay-1",
      chatOpen: true,
      database: "default",
      pending: false,
    });
    hookState.index = 0;
    const assistantItems = historyItems(
      CarbonChatHistory({ ...props, sections: withAssistantHandle }) as ReactNode,
      "HistoryPanelItem",
    );
    expect(assistantItems.get("custom-run-1")).not.toHaveProperty("data-agent");
    expect(assistantItems.get("custom-run-1")?.["data-handle-icon"]).toBe("");
    expect(assistantItems.get("custom-run-1")?.["data-tooltip"]).toBe("nimble-paper-plane");
    expect(String(assistantItems.get("custom-run-1")?.name)).not.toContain("nimble-paper-plane");

    // Project chat replaces provider logo with handle icon and exposes handle only via tooltip,
    // after its activity: it waits on its running worker.
    expect(items.get("chat-1")).not.toHaveProperty("data-agent");
    expect(items.get("chat-1")?.["data-handle-icon"]).toBe("");
    expect(items.get("chat-1")?.["data-tooltip"]).toBe("Monitoring 1 agent · humble-dragonfly");
    expect(items.get("chat-1")?.style).toHaveProperty("--chat-history-agent-logo");
    expect(String(items.get("chat-1")?.name)).not.toContain("humble-dragonfly");

    // Project worker and Relay worker render handle icon and hover tooltip; both are at work.
    expect(items.get("worker-1")?.["data-handle-icon"]).toBe("");
    expect(items.get("worker-1")?.["data-tooltip"]).toBe("Working · calm-fox");
    expect(items.get("worker-1")?.style).toHaveProperty("--chat-history-agent-logo");
    expect(String(items.get("worker-1")?.name)).not.toContain("calm-fox");

    expect(items.get("relay-worker")?.["data-handle-icon"]).toBe("");
    expect(items.get("relay-worker")?.["data-tooltip"]).toBe("Working · wise-swan");
    expect(items.get("relay-worker")?.style).toHaveProperty("--chat-history-agent-logo");
    expect(String(items.get("relay-worker")?.name)).not.toContain("wise-swan");
  });
});

describe("Carbon chat history assistants", () => {
  const sections = buildChatHistorySections({
    chats,
    runs,
    loadedProjects: [],
    customAgents,
    selectedId: undefined,
    chatOpen: false,
    database: "default",
    pending: false,
    manageAssistants: true,
  });
  const assistants = { pending: false, create: vi.fn(), createIn: vi.fn(), run: vi.fn() };
  const render = (manage: boolean) => {
    hookState.index = 0;
    hookState.slots = [];
    return CarbonChatHistory({
      sections,
      collapsedGroups: new Set(),
      loadedProjects: [],
      database: "default",
      navigation: { pending: false, error: "", open: vi.fn() } as unknown as NavigationActions,
      onOpenProject: () => {},
      onConnectDatabase: () => {},
      ...(manage ? { assistants } : {}),
    }) as ReactNode;
  };

  it("puts New Assistant on the Custom Assistants group's header", () => {
    const tree = elements(render(true));
    const group = tree.find((element) => element.props["data-history-assistants-group"] === "");
    const button = elements(group?.props.children as ReactNode).find(
      (element) => element.props.onCreate,
    );
    expect(button?.props).toMatchObject({ id: "chat-history-new-assistant", disabled: false });
    (button?.props.onCreate as (() => void) | undefined)?.();
    expect(assistants.create).toHaveBeenCalledOnce();
    expect(
      tree.find((element) => element.props["data-history-group"] === "Archived Assistants"),
    ).toBeUndefined();
  });

  it("edits and archives an assistant from its row, and offers no Restore (REQ-015)", () => {
    const items = historyItems(render(true), "HistoryPanelItem");
    const reviewer = items.get("custom-run-1");
    expect(
      (reviewer?.actions as { text: string }[] | undefined)?.map((action) => action.text),
    ).toEqual(["Edit", "Archive"]);
    (reviewer?.onMenuAction as ((event: Event) => void) | undefined)?.(
      new CustomEvent("action", { detail: { action: "Edit" } }),
    );
    expect(assistants.run).toHaveBeenLastCalledWith("Edit", {
      id: "agent-1",
      revision: 1,
      archived: false,
    });
    expect(items.has("custom-agent:agent-archived")).toBe(false);
    for (const item of items.values())
      expect(
        ((item.actions as { text: string }[] | undefined) ?? []).map((action) => action.text),
      ).not.toContain("Restore");
  });

  it("only opens assistants where they are not managed", () => {
    const tree = render(false);
    const items = historyItems(tree, "HistoryPanelItem");
    expect(items.get("custom-run-1")?.actions).toEqual([]);
    expect(
      elements(tree).some((element) => element.props["data-history-assistants-group"] === ""),
    ).toBe(false);
  });

  it("keeps referentially identical item actions across renders so Lit rows skip Shadow DOM re-renders", () => {
    const withProject = buildChatHistorySections({
      chats,
      runs,
      loadedProjects: [projectA],
      customAgents,
      selectedId: undefined,
      chatOpen: false,
      database: "default",
      pending: false,
      manageAssistants: true,
    });
    const renderWith = (pending: boolean) => {
      hookState.index = 0;
      hookState.slots = [];
      return CarbonChatHistory({
        sections: withProject,
        collapsedGroups: new Set(),
        loadedProjects: [projectA],
        database: "default",
        navigation: { pending, error: "", open: vi.fn() } as unknown as NavigationActions,
        onOpenProject: () => {},
        onConnectDatabase: () => {},
        assistants: { ...assistants, pending },
      }) as ReactNode;
    };
    const first = historyItems(renderWith(false), "HistoryPanelItem");
    const second = historyItems(renderWith(false), "HistoryPanelItem");
    expect(second.get("chat-1")?.actions).toBe(first.get("chat-1")?.actions);
    expect(second.get("custom-run-1")?.actions).toBe(first.get("custom-run-1")?.actions);
    // An archived assistant has no row here at all: only Settings, Archive lists it (REQ-016).
    expect(first.has("custom-agent:agent-archived")).toBe(false);
    expect(second.has("custom-agent:agent-archived")).toBe(false);
    expect(second.get("relay-1")?.actions).toBe(first.get("relay-1")?.actions);

    const disabled = historyItems(renderWith(true), "HistoryPanelItem");
    const firstDisabled = (id: string) =>
      (disabled.get(id)?.actions as { disabled: boolean }[] | undefined)?.[0]?.disabled;
    expect(disabled.get("chat-1")?.actions).not.toBe(first.get("chat-1")?.actions);
    expect(firstDisabled("chat-1")).toBe(true);
    expect(firstDisabled("custom-run-1")).toBe(true);
    expect(disabled.get("custom-run-1")?.actions).not.toBe(first.get("custom-run-1")?.actions);
    // Disabled actions are stable too.
    const again = historyItems(renderWith(true), "HistoryPanelItem");
    expect(again.get("chat-1")?.actions).toBe(disabled.get("chat-1")?.actions);
    expect(again.get("custom-run-1")?.actions).toBe(disabled.get("custom-run-1")?.actions);
  });
});

describe("chat history activity diamond", () => {
  // Each case builds its own chats and runs, so the cases do not depend on their order.
  const rows = (chatStatus: string, workerStatuses: Record<string, string>) => {
    const ownChats = chats.map((chat) =>
      chat.run?.id === "chat-1" ? { ...chat, run: { ...chat.run, status: chatStatus } } : chat,
    ) as OrchestrationChat[];
    const ownRuns = runs.map((run) => ({
      ...run,
      record: { ...run.record, status: workerStatuses[run.record.id] ?? run.record.status },
    })) as DesktopRun[];
    const items = buildChatHistorySections({
      chats: ownChats,
      runs: ownRuns,
      loadedProjects: [projectA],
      customAgents,
      selectedId: "worker-1",
      chatOpen: false,
      database: "/db.sqlite",
      pending: false,
    }).flatMap((section) => section.items);
    return new Map(items.map((item) => [item.id, historyRowProps(item)]));
  };

  it("shows the diamond on an idle chat while a worker it dispatched runs", () => {
    const chat = rows("idle", { "worker-1": "running" }).get("chat-1");
    expect(chat?.["data-working"]).toBe("");
    expect(chat?.["data-activity"]).toBe("monitoring");
    expect(chat?.["data-tooltip"]).toBe("Monitoring 1 agent");
  });

  it("shows the diamond on Relay while its own worker runs", () => {
    const relay = rows("idle", { "relay-worker": "queued" }).get("relay-1");
    expect(relay?.["data-activity"]).toBe("monitoring");
    expect(relay?.["data-tooltip"]).toBe("Monitoring 1 agent");
  });

  it("hides the diamond once the workers end", () => {
    const ended = rows("idle", { "worker-1": "finished", "relay-worker": "idle" });
    for (const id of ["chat-1", "relay-1"]) {
      expect(ended.get(id)).not.toHaveProperty("data-working");
      expect(ended.get(id)).not.toHaveProperty("data-activity");
      expect(ended.get(id)).not.toHaveProperty("data-tooltip");
    }
  });

  it("says Working while the chat's own turn runs, though its workers run too", () => {
    const chat = rows("running", { "worker-1": "running" }).get("chat-1");
    expect(chat?.["data-working"]).toBe("");
    expect(chat?.["data-activity"]).toBe("working");
    expect(chat?.["data-tooltip"]).toBe("Working");
  });

  it("does not count a worker that waits on an approval", () => {
    const chat = rows("idle", { "worker-1": "waiting" }).get("chat-1");
    expect(chat).not.toHaveProperty("data-working");
  });
});

describe("chat history unread dot", () => {
  const rows = (unreadById: Record<string, boolean>) =>
    new Map(
      buildChatHistorySections({
        chats,
        runs,
        loadedProjects: [projectA],
        customAgents,
        selectedId: undefined,
        chatOpen: false,
        database: "/db.sqlite",
        pending: false,
        unreadById,
      })
        .flatMap((section) => section.items)
        .map((item) => [item.id, { item, props: historyRowProps(item) }]),
    );

  it("marks Relay and project chat rows only, never assistants or workers (REQ-001)", () => {
    const shown = rows({
      "relay-1": true,
      "chat-1": true,
      "custom-run-1": true,
      "worker-1": true,
      "relay-worker": true,
    });
    const marked = [...shown].filter(([, row]) => "data-unread" in row.props).map(([id]) => id);
    expect(marked).toEqual(["relay-1", "chat-1"]);
    expect(shown.get("custom-run-1")?.item.unread).toBe(false);
    expect(shown.get("worker-1")?.item.unread).toBe(false);
  });

  it("names the dot in the row's tooltip, beside its activity and handle (REQ-009)", () => {
    const shown = rows({ "relay-1": true, "chat-1": true });
    expect(shown.get("relay-1")?.props["data-tooltip"]).toBe(
      "Monitoring 1 agent · Unread messages",
    );
    expect(shown.get("chat-1")?.props["data-tooltip"]).toContain("Unread messages");
    const plain = rows({});
    expect(plain.get("chat-1")?.props).not.toHaveProperty("data-unread");
    expect(plain.get("chat-1")?.props["data-tooltip"] ?? "").not.toContain("Unread");
  });

  it("keeps the row's label the same with or without the dot (REQ-011)", () => {
    const labels = (unread: boolean) =>
      [...rows(unread ? { "relay-1": true, "chat-1": true } : {}).values()].map(
        ({ item }) => item.label,
      );
    expect(labels(true)).toEqual(labels(false));
  });
});

describe("chat history search results", () => {
  it("never show the unread dot or its description, even for an unread chat (REQ-001)", () => {
    const items = buildChatHistorySections({
      chats,
      runs,
      loadedProjects: [projectA],
      customAgents,
      selectedId: undefined,
      chatOpen: false,
      database: "/db.sqlite",
      pending: false,
      unreadById: { "relay-1": true, "chat-1": true },
    }).flatMap((section) => section.items);
    const unread = items.filter((item) => item.unread);
    expect(unread.map((item) => item.id)).toEqual(["relay-1", "chat-1"]);
    for (const item of unread) {
      expect(historyRowProps(item)).toHaveProperty("data-unread");
      const result = historyRowProps(item, "search");
      expect(result).not.toHaveProperty("data-unread");
      expect(result["data-tooltip"] ?? "").not.toContain("Unread");
    }
  });
});
