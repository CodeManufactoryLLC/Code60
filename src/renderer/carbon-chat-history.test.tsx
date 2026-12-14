import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type {
  CustomAgentSummary,
  DesktopRun,
  OpenProject,
  OrchestrationChat,
} from "../bridge/index.js";
import CarbonChatHistory, { type CarbonChatHistoryProps } from "./carbon-chat-history.js";
import {
  buildChatHistorySections,
  filterChatHistoryItems,
  unreadLabel,
} from "./chat-history-model.js";
import { CHAT_DRAG_TYPE } from "./chat-history-order.js";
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
      openProjects: [projectA, projectB],
      customAgents,
      selectedId: "chat-1",
      chatOpen: true,
      database: "/db.sqlite",
      pending: false,
      unreadById: { "relay-1": 2 },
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
      openProjects: [projectA, projectB],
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

  describe("working spinner", () => {
    type Status = string | undefined;
    // Statuses for the project chat, its worker, the Relay worker and the Custom Assistant's
    // worker; an orphan project run is listed only when `orphan` is given.
    const working = ({
      chat = "idle",
      worker = "idle",
      workerView,
      relayWorker = "idle",
      agentWorker = "idle",
      orphan,
    }: {
      chat?: Status;
      worker?: Status;
      workerView?: Status;
      relayWorker?: Status;
      agentWorker?: Status;
      orphan?: Status;
    }) => {
      const withChats = chats.map((entry) => {
        if (entry.projectId === "proj-a" && entry.run)
          return { ...entry, run: { ...entry.run, status: chat } };
        if (entry.customAgentId === "agent-1") return { ...entry, workers: ["agent-worker"] };
        return entry;
      }) as OrchestrationChat[];
      const withRuns = [
        {
          record: { id: "relay-worker", agent: "claude", status: relayWorker },
          relay: { conversationId: "relay-1" },
        },
        {
          record: { id: "worker-1", agent: "codex", status: worker },
          ...(workerView ? { view: { id: "worker-1", status: workerView, pending: [] } } : {}),
        },
        { record: { id: "worker-finished", agent: "codex", status: "finished" } },
        {
          record: { id: "agent-worker", agent: "codex", status: agentWorker },
          relay: { conversationId: "custom-conv-1" },
        },
        ...(orphan ? [{ record: { id: "orphan", agent: "codex", status: orphan } }] : []),
      ] as unknown as DesktopRun[];
      return Object.fromEntries(
        buildChatHistorySections({
          chats: withChats,
          runs: withRuns,
          openProjects: [{ ...projectA, workerIds: [...projectA.workerIds, "orphan"] }, projectB],
          customAgents,
          selectedId: undefined,
          chatOpen: false,
          database: "/db.sqlite",
          pending: false,
        }).flatMap((section) => section.items.map((item) => [item.id, item.working])),
      );
    };
    const none = {
      "relay-1": false,
      "relay-worker": false,
      "custom-agent:agent-2": false,
      "custom-run-1": false,
      "agent-worker": false,
      "chat-1": false,
      "worker-1": false,
      "new-session:proj-b": false,
    };

    it("spins nothing while nothing runs", () => {
      expect(working({})).toEqual(none);
    });

    it("spins an idle chat, not its worker, while an owned worker runs", () => {
      for (const status of ["running", "queued"])
        expect(working({ worker: status })).toEqual({ ...none, "chat-1": true });
    });

    it("spins a chat taking its own turn", () => {
      expect(working({ chat: "running" })).toEqual({ ...none, "chat-1": true });
      expect(working({ chat: "queued" })["chat-1"]).toBe(true);
      expect(working({ chat: "finished" })["chat-1"]).toBe(false);
    });

    it("does not count a chat or worker waiting on an approval", () => {
      // Waiting on an approval is shown by the "waiting" count, not the spinner.
      expect(working({ chat: "waiting" })).toEqual(none);
      expect(working({ worker: "running", workerView: "waiting" })).toEqual(none);
    });

    it("spins Relay and a Custom Assistant for their own workers", () => {
      expect(working({ relayWorker: "running" })).toEqual({ ...none, "relay-1": true });
      expect(working({ agentWorker: "running" })).toEqual({ ...none, "custom-run-1": true });
    });

    it("spins no row for a running worker no chat owns", () => {
      expect(working({ orphan: "running" })).toEqual({ ...none, orphan: false });
    });
  });

  it("filters across Relay, Custom Assistants, project chats, project names, and workers", () => {
    const sections = buildChatHistorySections({
      chats,
      runs,
      openProjects: [projectA, projectB],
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

  describe("spec chats", () => {
    const specChat = (id: string, projectId: string, extra: Record<string, unknown> = {}) =>
      ({
        kind: "project",
        projectId,
        title: `Spec ${id}`,
        spec: { id: "00000000-0000-4000-8000-000000000001" },
        run: { id, agent: "claude", status: "idle", turns: 1, pending: [] },
        workers: [],
        ...extra,
      }) as unknown as OrchestrationChat;
    const specChats = [
      ...chats,
      specChat("spec-a", "proj-a", {
        workers: ["spec-worker"],
        retiredWorkers: ["spec-retired"],
        workerLabels: { "spec-worker": "Spec writer" },
      }),
      specChat("spec-b", "proj-b"),
    ];
    const specRuns = [
      ...runs,
      { record: { id: "spec-worker", agent: "codex", status: "running" } },
      { record: { id: "spec-retired", agent: "codex", status: "running" } },
    ] as unknown as DesktopRun[];
    const projectWithSpecs: OpenProject = {
      ...projectA,
      chatIds: ["chat-1", "spec-a"],
      workerIds: [...projectA.workerIds, "spec-worker", "spec-retired"],
    };
    const projectOnlySpecs: OpenProject = { ...projectB, chatIds: ["spec-b"] };
    const build = (
      selectedId: string | undefined,
      { loadedProjects = true }: { loadedProjects?: boolean } = {},
    ) =>
      buildChatHistorySections({
        chats: specChats,
        runs: specRuns,
        openProjects: loadedProjects ? [projectWithSpecs, projectOnlySpecs] : undefined,
        customAgents: [],
        selectedId,
        chatOpen: true,
        database: "/db.sqlite",
        pending: false,
      });
    const ids = (sections: ReturnType<typeof build>) =>
      sections.flatMap((section) => section.items.map((item) => item.id));

    it("leaves spec chats and their workers out while keeping normal chats", () => {
      const sections = build(undefined);
      expect(sections.find((section) => section.title === "alpha")?.items.map((i) => i.id)).toEqual(
        ["chat-1", "worker-1"],
      );
      for (const hidden of ["spec-a", "spec-b", "spec-worker", "spec-retired"])
        expect(ids(sections)).not.toContain(hidden);
    });

    it("leaves them out of the fallback Projects section too", () => {
      const sections = build(undefined, { loadedProjects: false });
      const projects = sections.find((section) => section.id === "history-projects");
      expect(projects?.items.map((item) => item.id)).toEqual(["chat-1", "worker-1"]);
    });

    it("shows New Session for a project whose only chats are spec chats", () => {
      const beta = build(undefined).find((section) => section.title === "beta");
      expect(beta?.items.map((item) => [item.id, item.kind])).toEqual([
        ["new-session:proj-b", "new-project-session"],
      ]);
    });

    it("selects no row when the selected chat or worker belongs to a spec chat", () => {
      for (const selected of ["spec-a", "spec-worker", "spec-retired"]) {
        const sections = build(selected);
        expect(ids(sections)).not.toContain(selected);
        expect(sections.flatMap((s) => s.items).some((item) => item.selected)).toBe(false);
      }
    });

    it("lights no row for a running worker of a spec chat", () => {
      const sections = build(undefined);
      // Only the owners of the fixture's normal running workers spin.
      expect(
        sections.flatMap((s) => s.items.filter((item) => item.working).map((item) => item.id)),
      ).toEqual(["relay-1", "chat-1"]);
    });

    it("keeps spec chats out of search", () => {
      const sections = build(undefined);
      expect(filterChatHistoryItems(sections, "spec")).toEqual([]);
      expect(filterChatHistoryItems(sections, "api").map((item) => item.id)).toEqual(["chat-1"]);
    });
  });

  it("disables database-dependent project rows while keeping Relay and Custom Assistants enabled", () => {
    const sections = buildChatHistorySections({
      chats,
      runs,
      openProjects: [projectA],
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

describe("Carbon chat history provider marks", () => {
  // Give Relay a run so its orchestrator row has a provider to show.
  const relayRun = { id: "relay-1", agent: "claude", status: "idle", turns: 1, pending: [] };
  const sections = buildChatHistorySections({
    chats: chats.map((chat, index) =>
      index === 0 ? ({ ...chat, run: relayRun } as unknown as OrchestrationChat) : chat,
    ),
    runs,
    openProjects: [projectA],
    customAgents,
    selectedId: "relay-1",
    chatOpen: true,
    database: "default",
    pending: false,
  });
  const props: CarbonChatHistoryProps = {
    sections,
    collapsedGroups: new Set(),
    openProjects: [projectA],
    database: "default",
    navigation: { pending: false, error: "" } as unknown as NavigationActions,
    onClose: () => {},
    onOpenProject: () => {},
    onConnectDatabase: () => {},
  };
  const render = () => {
    hookState.index = 0;
    return CarbonChatHistory(props) as ReactNode;
  };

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
      // Worker rows never spin; their running workers spin the owning chat's ring instead.
      expect(items.get(worker)?.["data-working"]).toBeUndefined();
    }
    expect(items.get("relay-1")?.["data-working"]).toBe("");
    expect(items.get("chat-1")?.["data-working"]).toBe("");
    expect(items.get("custom-run-1")?.["data-working"]).toBeUndefined();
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
      expect(items.get(worker)?.["data-working"]).toBeUndefined();
    }
    expect(items.get("relay-1")?.["data-working"]).toBe("");
    expect(items.get("chat-1")?.["data-working"]).toBe("");
  });
});

describe("Carbon chat history unread dot", () => {
  const relayRun = { id: "relay-1", agent: "claude", status: "idle", turns: 1, pending: [] };
  const build = (unreadById: Record<string, number>) =>
    buildChatHistorySections({
      chats: chats.map((chat, index) =>
        index === 0 ? ({ ...chat, run: relayRun } as unknown as OrchestrationChat) : chat,
      ),
      runs,
      openProjects: [projectA],
      customAgents,
      selectedId: undefined,
      chatOpen: false,
      database: "default",
      pending: false,
      unreadById,
    });
  const render = (unreadById: Record<string, number>, search?: string) => {
    const props: CarbonChatHistoryProps = {
      sections: build(unreadById),
      collapsedGroups: new Set(),
      openProjects: [projectA],
      database: "default",
      navigation: { pending: false, error: "" } as unknown as NavigationActions,
      onClose: () => {},
      onOpenProject: () => {},
      onConnectDatabase: () => {},
    };
    hookState.slots = [];
    hookState.index = 0;
    let tree = CarbonChatHistory(props) as ReactNode;
    if (search !== undefined) {
      const toolbar = elements(tree).find((element) => element.type === historyStub.HistoryToolbar);
      const onSearchInput = toolbar?.props.onSearchInput as (event: Event) => void;
      onSearchInput(new CustomEvent("input", { detail: { value: search } }));
      hookState.index = 0;
      tree = CarbonChatHistory(props) as ReactNode;
    }
    return historyItems(tree, search === undefined ? "HistoryPanelItem" : "HistorySearchItem");
  };
  // Workers never get unread counts from the panel, so a stray count for one must still not
  // paint a dot.
  const unread = { "relay-1": 3, "custom-run-1": 1, "chat-1": 12, "worker-1": 4 };
  const agentRows = ["relay-1", "custom-run-1", "chat-1"];

  it("shows one dot on unread Relay, Custom Assistant and project rows and speaks the count", () => {
    const items = render(unread);
    for (const id of agentRows) {
      expect(items.get(id)?.["data-unread"]).toBe("");
      expect(String(items.get(id)?.name)).not.toMatch(/unread/);
    }
    // Any count is one dot; the count is in the spoken label only.
    expect(items.get("chat-1")?.style).toMatchObject({
      "--chat-history-unread-label": '", 12 unread"',
      "--chat-history-agent-logo": expect.any(String),
    });
    expect(items.get("relay-1")?.style).toHaveProperty(
      "--chat-history-unread-label",
      '", 3 unread"',
    );
    // Approvals keep their visible text.
    expect(items.get("chat-1")?.name).toBe("API refactor (1 waiting)");
  });

  it("hides the dot at zero and never shows it on worker rows", () => {
    const quiet = render({});
    for (const id of [...agentRows, "relay-worker", "worker-1"])
      expect(quiet.get(id)).not.toHaveProperty("data-unread");
    const items = render(unread);
    for (const id of ["relay-worker", "worker-1"]) {
      expect(items.get(id)).not.toHaveProperty("data-unread");
      expect(items.get(id)).not.toHaveProperty("style");
    }
    expect(unreadLabel({ kind: "worker", unread: 4 })).toBeUndefined();
    expect(unreadLabel({ kind: "project-chat", unread: 0 })).toBeUndefined();
    expect(unreadLabel({ kind: "custom-agent", unread: 1 })).toBe(", 1 unread");
  });

  it("gives search results the same dot and still matches the chat name", () => {
    const items = render(unread, "api refactor");
    expect([...items.keys()]).toEqual(["chat-1"]);
    expect(items.get("chat-1")?.["data-unread"]).toBe("");
    expect(items.get("chat-1")?.name).toBe("API refactor (1 waiting)");
    expect(items.get("chat-1")?.style).toHaveProperty(
      "--chat-history-unread-label",
      '", 12 unread"',
    );
    expect(render(unread, "unread").size).toBe(0);
  });
});

describe("chat history order", () => {
  // Two chats in project alpha: chat-1 (with worker-1) and chat-2.
  const second = {
    kind: "project",
    projectId: "proj-a",
    title: "Docs pass",
    run: { id: "chat-2", agent: "codex", status: "idle", turns: 1, pending: [] },
    workers: [],
  } as unknown as OrchestrationChat;
  const place = (positions: Record<string, number>) =>
    [...chats, second].map((chat) =>
      chat.run && positions[chat.run.id] !== undefined
        ? ({ ...chat, position: positions[chat.run.id] } as OrchestrationChat)
        : chat,
    );
  const alpha = (positions: Record<string, number>, extra: OrchestrationChat[] = []) =>
    buildChatHistorySections({
      chats: [...place(positions), ...extra],
      runs,
      openProjects: [projectA],
      customAgents: [],
      selectedId: undefined,
      chatOpen: false,
      database: "default",
      pending: false,
    })
      .find((section) => section.title === "alpha")
      ?.items.map((item) => [item.id, item.parentId ?? null]);

  describe("model", () => {
    it("keeps the listed order before any reorder", () => {
      expect(alpha({})).toEqual([
        ["chat-1", null],
        ["worker-1", "chat-1"],
        ["chat-2", null],
      ]);
    });

    it("sorts by position with each chat's workers directly under it", () => {
      expect(alpha({ "chat-2": 0, "chat-1": 1 })).toEqual([
        ["chat-2", null],
        ["chat-1", null],
        ["worker-1", "chat-1"],
      ]);
    });

    it("lists a chat created after a reorder at the end, as new chats appear today", () => {
      const newest = {
        ...second,
        title: "Newest",
        run: { ...second.run, id: "chat-3" },
      } as OrchestrationChat;
      expect(alpha({ "chat-2": 0, "chat-1": 1 }, [newest])?.map(([id]) => id)).toEqual([
        "chat-2",
        "chat-1",
        "worker-1",
        "chat-3",
      ]);
    });
  });

  describe("panel", () => {
    const setup = (
      options: { pending?: boolean; result?: boolean; positions?: Record<string, number> } = {},
    ) => {
      const chatAction = vi.fn(() => Promise.resolve(options.result ?? true));
      const sections = buildChatHistorySections({
        chats: place(options.positions ?? {}),
        runs,
        openProjects: [projectA],
        customAgents,
        selectedId: undefined,
        chatOpen: false,
        database: "default",
        pending: options.pending ?? false,
      });
      const props: CarbonChatHistoryProps = {
        sections,
        collapsedGroups: new Set(),
        openProjects: [projectA],
        database: "default",
        navigation: {
          pending: options.pending ?? false,
          error: "",
          chatAction,
        } as unknown as NavigationActions,
        onClose: () => {},
        onOpenProject: () => {},
        onConnectDatabase: () => {},
      };
      hookState.slots = [];
      const render = () => {
        hookState.index = 0;
        return historyItems(CarbonChatHistory(props) as ReactNode, "HistoryPanelItem");
      };
      return { render, chatAction };
    };
    type Props = Record<string, unknown>;
    const handler = (props: Props | undefined, name: string) =>
      props?.[name] as ((event: unknown) => void) | undefined;
    const dragEvent = (types: string[] = [CHAT_DRAG_TYPE], clientY = 5) => ({
      clientY,
      preventDefault: vi.fn(),
      relatedTarget: null,
      currentTarget: {
        getBoundingClientRect: () => ({ top: 0, height: 20 }),
        contains: () => false,
      },
      dataTransfer: { types, setData: vi.fn(), effectAllowed: "", dropEffect: "" },
    });
    const menu = (props: Props | undefined) =>
      ((props?.actions ?? []) as { text: string; disabled: boolean }[]).map((action) => [
        action.text,
        action.disabled,
      ]);

    it("offers moves in a project chat's menu, disabled at the edges", () => {
      const items = setup().render();
      expect(menu(items.get("chat-1"))).toEqual([
        ["Rename", false],
        ["Move up", true],
        ["Move down", false],
        ["Move to top", true],
        ["Move to bottom", false],
        ["Archive", false],
      ]);
      expect(menu(items.get("chat-2")).slice(1, 5)).toEqual([
        ["Move up", false],
        ["Move down", true],
        ["Move to top", false],
        ["Move to bottom", true],
      ]);
      // Custom Assistants have no manage menu, so no moves either.
      expect(menu(items.get("custom-run-1"))).toEqual([]);
    });

    it("sends the project's new order from the menu", () => {
      const { render, chatAction } = setup();
      const onMenuAction = handler(render().get("chat-1"), "onMenuAction");
      onMenuAction?.(new CustomEvent("action", { detail: { action: "Move down" } }));
      expect(chatAction).toHaveBeenCalledWith(
        { type: "reorder", projectId: "proj-a", ids: ["chat-2", "chat-1"] },
        undefined,
      );
    });

    it("makes only project chat rows draggable, and none while an action runs", () => {
      const items = setup().render();
      expect(items.get("chat-1")?.draggable).toBe(true);
      expect(items.get("chat-2")?.draggable).toBe(true);
      for (const id of ["worker-1", "relay-1", "relay-worker", "custom-run-1"])
        expect(items.get(id)?.draggable).toBeUndefined();
      // Rows outside a project section are not drop targets at all.
      expect(items.get("relay-1")?.onDragOver).toBeUndefined();
      const busy = setup({ pending: true }).render();
      expect(busy.get("chat-1")?.draggable).toBeUndefined();
      expect(
        menu(busy.get("chat-2"))
          .slice(1, 5)
          .every(([, disabled]) => disabled),
      ).toBe(true);
    });

    it("draws the insertion line, drops, and shows the new order until the host confirms", async () => {
      const { render, chatAction } = setup();
      const start = dragEvent();
      handler(render().get("chat-2"), "onDragStart")?.(start);
      expect(start.dataTransfer.setData).toHaveBeenCalledWith(CHAT_DRAG_TYPE, "chat-2");
      let items = render();
      expect(items.get("chat-2")?.["data-dragging"]).toBe("");

      // Another drag type, and the worker row, are refused.
      const file = dragEvent(["Files"]);
      handler(items.get("chat-1"), "onDragOver")?.(file);
      expect(file.preventDefault).not.toHaveBeenCalled();
      const overWorker = dragEvent();
      handler(items.get("worker-1"), "onDragOver")?.(overWorker);
      expect(overWorker.preventDefault).not.toHaveBeenCalled();

      const over = dragEvent([CHAT_DRAG_TYPE], 5);
      handler(items.get("chat-1"), "onDragOver")?.(over);
      expect(over.preventDefault).toHaveBeenCalled();
      expect(over.dataTransfer.dropEffect).toBe("move");
      items = render();
      expect(items.get("chat-1")?.["data-drop-edge"]).toBe("before");

      handler(items.get("chat-1"), "onDrop")?.(dragEvent([CHAT_DRAG_TYPE], 5));
      expect(chatAction).toHaveBeenCalledWith(
        { type: "reorder", projectId: "proj-a", ids: ["chat-2", "chat-1"] },
        undefined,
      );
      items = render();
      expect([...items.keys()].filter((id) => id.startsWith("chat") || id === "worker-1")).toEqual([
        "chat-2",
        "chat-1",
        "worker-1",
      ]);
      expect(items.get("chat-1")?.["data-drop-edge"]).toBeUndefined();
      expect(items.get("chat-2")?.["data-dragging"]).toBeUndefined();
      await vi.waitFor(() => expect(chatAction).toHaveReturned());
      await Promise.resolve();
      // Confirmed: the order stays until the next snapshot brings the saved one.
      expect([...render().keys()].filter((id) => id.startsWith("chat"))).toEqual([
        "chat-2",
        "chat-1",
      ]);
    });

    it("reverts the shown order when the host refuses the reorder", async () => {
      const { render, chatAction } = setup({ result: false });
      handler(
        render().get("chat-1"),
        "onMenuAction",
      )?.(new CustomEvent("action", { detail: { action: "Move to bottom" } }));
      expect([...render().keys()].filter((id) => id.startsWith("chat"))).toEqual([
        "chat-2",
        "chat-1",
      ]);
      await vi.waitFor(() => expect(chatAction).toHaveReturned());
      await vi.waitFor(() =>
        expect([...render().keys()].filter((id) => id.startsWith("chat"))).toEqual([
          "chat-1",
          "chat-2",
        ]),
      );
    });
  });
});
