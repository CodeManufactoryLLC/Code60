import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CampaignSummary,
  CampaignTask,
  CustomAgentSummary,
  DesktopRun,
  OrchestrationChat,
} from "../../bridge/index.js";
import { accordionModel, ORCHESTRATOR_NAME, shownChildren } from "./campaign-accordion.js";
import {
  accordionStateKey,
  campaignOpen,
  loadAccordionState,
  parseAccordionState,
  pruneAccordionState,
  rowOpen,
  saveAccordionState,
  sectionOpen,
  setCampaignOpen,
  setRowOpen,
  setSectionOpen,
} from "./campaign-accordion-state.js";
import { type CampaignView, campaignViews } from "./campaign-model.js";

const task = (id: string, change: Partial<CampaignTask["task"]> = {}): CampaignTask => ({
  digest: `${id}-1`,
  modified: "",
  task: { format: 1, id, title: id, status: "open", ...change } as CampaignTask["task"],
});
const summary = (change: Partial<CampaignSummary> = {}) =>
  ({
    id: "w",
    projectId: "p",
    title: "Orders",
    archived: false,
    tasks: [],
    unreadable: [],
    questions: [],
    limits: { autonomy: "pull_request", dailyMinutes: null },
    confirmations: [],
    rules: [],
    ruleHistory: [],
    ruleProposals: [],
    pullRequests: [],
    ...change,
  }) as unknown as CampaignSummary;
const assistant = (id: string, name = id, change: Partial<CustomAgentSummary> = {}) =>
  ({ id, name, revision: 1, archived: false, campaign: "w", ...change }) as CustomAgentSummary;
const run = (id: string, status = "running") =>
  ({
    record: { id, status },
    view: { id, status, pending: [] },
  }) as unknown as DesktopRun;
const ownerChat = (workers: string[] = []) =>
  ({
    id: "owner",
    run: { id: "owner", status: "idle", pending: [] },
    campaign: { id: "w" },
    workers,
  }) as unknown as OrchestrationChat;
const assistantChat = (id: string, agent: string, workers: string[] = []) =>
  ({
    id,
    kind: "relay",
    customAgentId: agent,
    run: { id, status: "idle", pending: [] },
    workers,
  }) as unknown as OrchestrationChat;
const only = (views: CampaignView[]) => {
  const [view] = views;
  if (!view) throw new Error("no view");
  return view;
};

describe("a campaign's accordion rows", () => {
  it("puts the Campaign Manager first, then the Orchestrator ahead of the other assistants", () => {
    const view = only(
      campaignViews(
        [summary()],
        [ownerChat()],
        [],
        [
          assistant("a", "Alpha"),
          assistant("o", ORCHESTRATOR_NAME),
          assistant("r", "My Code Reviewer"),
          assistant("x", "Gone", { archived: true }),
        ],
      ),
    );
    const model = accordionModel(view);
    expect(model.manager).toMatchObject({ kind: "owner", label: "Campaign Manager", id: "owner" });
    expect(model.manager.row).toEqual({ kind: "agent", campaignId: "w", runId: "owner" });
    // Archived assistants are listed only in Settings, Archive.
    expect(model.assistants.map(({ label, kind }) => [label, kind])).toEqual([
      [ORCHESTRATOR_NAME, "orchestrator"],
      ["Alpha", "assistant"],
      ["My Code Reviewer", "assistant"],
    ]);
    expect(model.assistants[1]?.row).toEqual({
      kind: "assistant",
      campaignId: "w",
      assistantId: "a",
    });
  });

  it("offers the Campaign Manager before its chat exists", () => {
    const model = accordionModel(only(campaignViews([summary()], [], [])));
    expect(model.manager).toMatchObject({ id: undefined, row: undefined, children: [] });
    expect(model.assistants).toEqual([]);
    expect(model.active).toBe(false);
  });

  it("lists each subagent under the agent that started it", () => {
    const view = only(
      campaignViews(
        [
          summary({
            tasks: [
              task("linked", {
                owner: { kind: "assistant", id: "r", label: "Reviewer" },
                agents: [{ id: "run-claimed" }],
              }),
              task("other", { agents: [{ id: "run-orphan" }] }),
              task("gone", {
                owner: { kind: "assistant", id: "x", label: "Gone" },
                agents: [{ id: "run-of-gone" }],
              }),
            ],
          }),
        ],
        [ownerChat(["run-owner"]), assistantChat("chat-o", "o", ["run-orch"])],
        ["run-owner", "run-orch", "run-claimed", "run-orphan", "run-of-gone"].map((id) => run(id)),
        [assistant("o", ORCHESTRATOR_NAME), assistant("r", "Reviewer")],
      ),
    );
    const model = accordionModel(view);
    const ids = (row: { children: { id: string | undefined }[] }) =>
      row.children.map(({ id }) => id);
    // One whose task an unknown assistant owns, or no one, falls back to the Work Owner.
    expect(ids(model.manager)).toEqual(["run-owner", "run-orphan", "run-of-gone"]);
    expect(ids(model.assistants[0] as never)).toEqual(["run-orch"]);
    expect(ids(model.assistants[1] as never)).toEqual(["run-claimed"]);
    expect(model.manager.children[0]).toMatchObject({
      kind: "subagent",
      key: "agent:run-owner",
      row: { kind: "agent", campaignId: "w", runId: "run-owner" },
    });
  });

  it("drops a subagent whose work is over, unless it is the one shown", () => {
    const view = only(
      campaignViews(
        [summary({ tasks: [task("t", { status: "done", agents: [{ id: "run-1" }] })] })],
        [ownerChat(["run-1"])],
        [run("run-1", "finished")],
      ),
    );
    expect(accordionModel(view).manager.children).toEqual([]);
    const selected = { kind: "agent", campaignId: "w", runId: "run-1" } as const;
    expect(accordionModel(view, {}, selected).manager.children.map(({ id }) => id)).toEqual([
      "run-1",
    ]);
  });

  it("marks rows whose chat has an unread reply", () => {
    const view = only(
      campaignViews(
        [summary()],
        [ownerChat(), assistantChat("chat-r", "r")],
        [],
        [assistant("r", "Reviewer"), assistant("q", "Quiet one")],
      ),
    );
    const model = accordionModel(view, { owner: 2, "chat-r": 1 });
    expect(model.manager.unread).toBe(true);
    expect(model.assistants.map(({ label, unread }) => [label, unread])).toEqual([
      ["Quiet one", false],
      ["Reviewer", true],
    ]);
    // Read, the mark goes.
    expect(accordionModel(view, { owner: 0, "chat-r": 0 }).manager.unread).toBe(false);
  });

  it("lists open pull requests and unfinished tasks only, with no limit on length", () => {
    const pulls = Array.from({ length: 40 }, (_, at) => ({
      repository: "acme/shop",
      number: at + 1,
      title: `Change ${at + 1}`,
      state: at === 0 ? "merged" : at === 1 ? "closed" : at === 2 ? "queued" : "open",
    }));
    const view = only(
      campaignViews(
        [
          summary({
            pullRequests: pulls as never,
            tasks: [
              task("open"),
              task("done", { status: "done" }),
              task("cancelled", { status: "cancelled" }),
              task("going", { status: "in_progress" }),
              task("stuck", { status: "blocked" }),
            ],
          }),
        ],
        [],
        [],
      ),
    );
    const model = accordionModel(view);
    expect(model.pulls).toHaveLength(38);
    expect(model.pulls.map(({ number }) => number)).not.toContain(1);
    expect(model.pulls.map(({ number }) => number)).not.toContain(2);
    // Blocked and under way come first.
    expect(model.tasks.map(({ id }) => id)).toEqual(["stuck", "going", "open"]);
  });

  it("spins the header's loader while anything in the campaign is at work", () => {
    const idle = only(campaignViews([summary()], [ownerChat()], []));
    expect(accordionModel(idle).active).toBe(false);
    const owner = { ...ownerChat(), run: { id: "owner", status: "running", pending: [] } };
    expect(accordionModel(only(campaignViews([summary()], [owner as never], []))).active).toBe(
      true,
    );
    const subagent = campaignViews([summary()], [ownerChat(["run-1"])], [run("run-1")]);
    expect(accordionModel(only(subagent)).active).toBe(true);
    // A task left in progress with no agent at work is not work that runs.
    const left = campaignViews(
      [summary({ tasks: [task("t", { status: "in_progress" })] })],
      [],
      [],
    );
    expect(accordionModel(only(left)).active).toBe(false);
    // One whose linked agent is at work is, though that agent is not listed by any chat.
    const linked = task("t", { status: "in_progress", agents: [{ id: "run-2" }] });
    const going = campaignViews([summary({ tasks: [linked] })], [], [run("run-2")]);
    expect(accordionModel(only(going)).active).toBe(true);
    const checks = { state: "pending", total: 3, failed: 0, pending: 1 };
    const pull = { repository: "a/b", number: 1, title: "x", state: "open", checks };
    const checking = campaignViews([summary({ pullRequests: [pull] as never })], [], []);
    expect(accordionModel(only(checking)).active).toBe(true);
    const busy = assistantChat("chat-r", "r");
    const working = { ...busy, run: { id: "chat-r", status: "running", pending: [] } };
    const helper = campaignViews([summary()], [working as never], [], [assistant("r")]);
    expect(accordionModel(only(helper)).active).toBe(true);
  });

  it("keeps a closed row's subagent that waits on the person or is shown", () => {
    const child = (id: string, state: "idle" | "waiting") => ({
      key: `agent:${id}`,
      kind: "subagent" as const,
      id,
      label: id,
      state,
      monitoring: 0,
      unread: false,
      row: { kind: "agent" as const, campaignId: "w", runId: id },
      children: [],
    });
    const row = { children: [child("a", "idle"), child("b", "waiting"), child("c", "idle")] };
    expect(shownChildren(row, true).map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(shownChildren(row, false).map(({ id }) => id)).toEqual(["b"]);
    const selected = { kind: "agent", campaignId: "w", runId: "c" } as const;
    expect(shownChildren(row, false, selected).map(({ id }) => id)).toEqual(["b", "c"]);
  });
});

describe("a campaign's remembered open and closed rows", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("starts every campaign open and every agent row closed", () => {
    expect(campaignOpen({}, "w")).toBe(true);
    expect(rowOpen({}, "w", "owner")).toBe(false);
  });

  it("keeps each campaign's state apart, and only what differs from the start", () => {
    let state = setCampaignOpen({}, "w", false);
    expect(state).toEqual({ w: { closed: true } });
    state = setRowOpen(state, "w", "assistant:o", true);
    state = setRowOpen(state, "other", "owner", true);
    expect(campaignOpen(state, "w")).toBe(false);
    expect(campaignOpen(state, "other")).toBe(true);
    expect(rowOpen(state, "w", "assistant:o")).toBe(true);
    expect(rowOpen(state, "w", "owner")).toBe(false);
    expect(rowOpen(state, "other", "owner")).toBe(true);
    // Nothing changes, so the same state comes back.
    expect(setCampaignOpen(state, "other", true)).toBe(state);
    expect(setRowOpen(state, "w", "assistant:o", true)).toBe(state);
    state = setCampaignOpen(state, "w", true);
    state = setRowOpen(state, "w", "assistant:o", false);
    expect(state).toEqual({ other: { open: ["owner"] } });
  });

  it("starts every section open, and keeps only the ones the person folded", () => {
    for (const section of ["assistants", "pulls", "tasks"] as const)
      expect(sectionOpen({}, "w", section)).toBe(true);
    let state = setSectionOpen({}, "w", "pulls", false);
    expect(state).toEqual({ w: { folded: ["pulls"] } });
    expect(sectionOpen(state, "w", "pulls")).toBe(false);
    expect(sectionOpen(state, "w", "tasks")).toBe(true);
    expect(sectionOpen(state, "other", "pulls")).toBe(true);
    expect(setSectionOpen(state, "w", "pulls", false)).toBe(state);
    // Sections sit beside the campaign's own state and its open rows, and each change keeps both.
    state = setRowOpen(setCampaignOpen(state, "w", false), "w", "owner", true);
    state = setSectionOpen(state, "w", "tasks", false);
    expect(state).toEqual({ w: { closed: true, open: ["owner"], folded: ["pulls", "tasks"] } });
    expect(parseAccordionState(JSON.stringify(state))).toEqual(state);
    state = setSectionOpen(setSectionOpen(state, "w", "pulls", true), "w", "tasks", true);
    expect(state).toEqual({ w: { closed: true, open: ["owner"] } });
    state = setRowOpen(setCampaignOpen(state, "w", true), "w", "owner", false);
    expect(state).toEqual({});
    // A section it does not know, or a repeat, is not kept.
    expect(parseAccordionState('{"w":{"folded":["tasks","tasks","files",3]}}')).toEqual({
      w: { folded: ["tasks"] },
    });
    expect(parseAccordionState('{"w":{"folded":"tasks"}}')).toEqual({});
    // Dropped with its campaign.
    expect(pruneAccordionState({ gone: { folded: ["tasks"] } }, ["w"])).toEqual({});
  });

  it("reads back what it wrote, and nothing from storage it cannot use", () => {
    const state = setRowOpen(setCampaignOpen({}, "w", false), "w", "owner", true);
    expect(parseAccordionState(JSON.stringify(state))).toEqual(state);
    for (const stored of [null, "", "{", "[]", "3", '{"w":3}', '{"w":{"closed":"yes"}}'])
      expect(parseAccordionState(stored)).toEqual({});
    expect(parseAccordionState('{"w":{"open":["a","a",3]}}')).toEqual({});
    expect(parseAccordionState('{"w":{"open":["a","a"]}}')).toEqual({ w: { open: ["a"] } });
  });

  it("drops the campaigns the database no longer lists, and keeps the state when none go", () => {
    const state = setRowOpen(setCampaignOpen({}, "w", false), "gone", "owner", true);
    expect(pruneAccordionState(state, ["w", "other"])).toEqual({ w: { closed: true } });
    expect(pruneAccordionState(state, ["w", "gone"])).toBe(state);
    expect(pruneAccordionState({}, [])).toEqual({});
  });

  it("remembers each database's state apart in local storage, and works on without it", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const state = setCampaignOpen({}, "w", false);
    saveAccordionState("/a/code60.sqlite", state);
    expect(accordionStateKey("/a/code60.sqlite")).toBe(
      'code60.campaignAccordion:["/a/code60.sqlite"]',
    );
    expect(stored.get(accordionStateKey("/a/code60.sqlite"))).toBe('{"w":{"closed":true}}');
    expect(loadAccordionState("/a/code60.sqlite")).toEqual(state);
    // Another database with a campaign of the same id starts from nothing.
    expect(loadAccordionState("/b/code60.sqlite")).toEqual({});
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(loadAccordionState("/a/code60.sqlite")).toEqual({});
    expect(() => saveAccordionState("/a/code60.sqlite", state)).not.toThrow();
  });
});
