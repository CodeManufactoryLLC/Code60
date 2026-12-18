import { describe, expect, it, vi } from "vitest";
import type { AlertRecord, DesktopRun, OrchestrationChat, Snapshot } from "../bridge/index.js";
import type { PendingPermission } from "../core/index.js";
import {
  alertProject,
  answerInboxApproval,
  answerWithStatus,
  applyInboxEffect,
  buildInbox,
  findInboxItem,
  findLiveApproval,
  inboxBucket,
  inboxCommand,
  inboxEffect,
  inboxOrder,
  keyboardEffect,
  moveSelection,
  ownsInboxKeys,
  parseApprovalKey,
  reconcileSelection,
} from "./inbox-model.js";

type InboxSnapshot = Pick<Snapshot, "chats" | "runs" | "knownProjects">;

let counter = 0;
function alert(overrides: Partial<AlertRecord>): AlertRecord {
  counter += 1;
  const id = `550e8400-e29b-41d4-a716-${String(counter).padStart(12, "0")}`;
  return {
    id,
    source: "health",
    severity: "error",
    title: `Alert ${counter}`,
    target: { kind: "page", id: "health-check" },
    read: false,
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
    ...overrides,
  };
}

const permission = (id: string, runId: string): PendingPermission => ({
  id,
  runId,
  toolCallId: "tool-1",
  title: "Run npm test",
  kind: "execute",
});

function chat(overrides: Partial<OrchestrationChat>): OrchestrationChat {
  return overrides as OrchestrationChat;
}

function worker(recordId: string, viewId: string, pending: PendingPermission[]): DesktopRun {
  return {
    record: { id: recordId },
    view: { id: viewId, pending },
  } as unknown as DesktopRun;
}

const snapshot: InboxSnapshot = {
  chats: [
    chat({
      kind: "project",
      projectId: "p-alpha",
      conversationId: "conv-alpha",
      run: { id: "chat-run", pending: [permission("chat-run#1", "chat-run")] } as never,
    }),
    chat({
      kind: "relay",
      conversationId: "relay-1",
      run: { id: "relay-run", pending: [] } as never,
    }),
  ],
  runs: [worker("worker-1", "worker-view", [permission("worker-view#3", "worker-view")])],
  knownProjects: [
    {
      id: "p-alpha",
      instanceId: "p-alpha",
      unsaved: true,
      path: "/work/alpha",
      openedAt: "2026-12-01T00:00:00.000Z",
      loaded: { active: true, chatIds: ["chat-run"], workerIds: [] },
    },
    {
      id: "p-beta",
      instanceId: "p-beta",
      unsaved: true,
      path: "/work/beta/",
      openedAt: "2026-12-01T00:00:00.000Z",
      loaded: {
        active: false,
        chatIds: [],
        workerIds: ["worker-1"],
        workerSummaries: [
          worker("worker-2", "beta-view", [permission("beta-view#1", "beta-view")]),
        ],
      },
    },
  ],
};

describe("inbox buckets", () => {
  it("puts decisions and sign-ins under Needs you, and outcomes and workflows under For your info", () => {
    expect(inboxBucket(alert({ source: "approval" }))).toBe("needs-you");
    expect(inboxBucket(alert({ source: "provider" }))).toBe("needs-you");
    expect(
      inboxBucket(alert({ source: "workflow", dedupeKey: "live:workflow:abc:needs-input:d1" })),
    ).toBe("for-info");
    expect(
      inboxBucket(alert({ source: "workflow", dedupeKey: "event:workflow-failed:abc:run" })),
    ).toBe("for-info");
    expect(inboxBucket(alert({ source: "plan", dedupeKey: "live:plan-draft:c:p:1" }))).toBe(
      "needs-you",
    );
    expect(inboxBucket(alert({ source: "plan", dedupeKey: "event:plan-failed:c:p:1" }))).toBe(
      "for-info",
    );
    expect(inboxBucket(alert({ source: "plan" }))).toBe("for-info");
    expect(inboxBucket(alert({ source: "automation" }))).toBe("for-info");
    expect(inboxBucket(alert({ source: "agent-finished" }))).toBe("for-info");
  });
});

describe("approval lookup", () => {
  it("parses run and permission ids from an approval key", () => {
    expect(parseApprovalKey("live:approval:run-1:run-1#2")).toEqual({
      runId: "run-1",
      permissionId: "run-1#2",
    });
    expect(parseApprovalKey("live:approval:no-permission")).toBeNull();
    expect(parseApprovalKey("live:approval:run-1:")).toBeNull();
    expect(parseApprovalKey("live:plan-draft:x:y")).toBeNull();
    expect(parseApprovalKey(undefined)).toBeNull();
  });

  it("finds the live chat, worker and background worker permission", () => {
    const chatAlert = alert({ source: "approval", dedupeKey: "live:approval:chat-run:chat-run#1" });
    expect(findLiveApproval(chatAlert, snapshot)).toMatchObject({
      route: "chat",
      runId: "chat-run",
      permission: { id: "chat-run#1", title: "Run npm test" },
    });
    const workerAlert = alert({
      source: "approval",
      dedupeKey: "live:approval:worker-view:worker-view#3",
    });
    expect(findLiveApproval(workerAlert, snapshot)).toMatchObject({ route: "worker" });
    const background = alert({
      source: "approval",
      dedupeKey: "live:approval:beta-view:beta-view#1",
    });
    expect(findLiveApproval(background, snapshot)?.permission.id).toBe("beta-view#1");
  });

  it("finds nothing once the permission is answered or for other sources", () => {
    const stale = alert({ source: "approval", dedupeKey: "live:approval:chat-run:chat-run#9" });
    expect(findLiveApproval(stale, snapshot)).toBeUndefined();
    const gone = alert({ source: "approval", dedupeKey: "live:approval:missing:missing#1" });
    expect(findLiveApproval(gone, snapshot)).toBeUndefined();
    expect(findLiveApproval(alert({ source: "approval" }), snapshot)).toBeUndefined();
    expect(findLiveApproval(stale, undefined)).toBeUndefined();
    expect(
      findLiveApproval(alert({ dedupeKey: "live:approval:chat-run:chat-run#1" }), snapshot),
    ).toBeUndefined();
  });

  it("answers chat approvals through the chat and worker approvals by permission id", async () => {
    const api = {
      action: vi.fn(async () => undefined),
      orchestrationChatAction: vi.fn(async () => undefined),
    };
    await answerInboxApproval(
      api,
      { route: "chat", runId: "chat-run", permission: permission("chat-run#1", "chat-run") },
      "allow",
    );
    expect(api.orchestrationChatAction).toHaveBeenCalledWith({
      type: "permission",
      id: "chat-run",
      permissionId: "chat-run#1",
      answer: "allow",
    });
    await answerInboxApproval(
      api,
      { route: "worker", runId: "w", permission: permission("w#2", "w") },
      "deny",
    );
    expect(api.action).toHaveBeenCalledWith({ type: "permission", id: "w#2", answer: "deny" });
    // A worker approval in a known project names it, so the backend never guesses.
    const project = "4f8c1b2e-0d3a-4c5b-9e6f-7a8b9c0d1e2f";
    await answerInboxApproval(
      api,
      { route: "worker", runId: "w", permission: permission("w#3", "w") },
      "allow",
      project,
    );
    expect(api.action).toHaveBeenLastCalledWith({
      type: "permission",
      id: "w#3",
      answer: "allow",
      projectId: project,
    });
    // "Allow for this session" takes the same path; the backend decides whether it applies.
    await answerInboxApproval(
      api,
      { route: "worker", runId: "w", permission: permission("w#4", "w") },
      "allow-session",
    );
    expect(api.action).toHaveBeenLastCalledWith({
      type: "permission",
      id: "w#4",
      answer: "allow-session",
    });
  });
});

describe("project grouping", () => {
  it("resolves projects from approvals, chats and workers but not Relay", () => {
    expect(alertProject(alert({ dedupeKey: "live:approval:chat-run:chat-run#1" }), snapshot)).toBe(
      "p-alpha",
    );
    expect(
      alertProject(alert({ target: { kind: "conversation", id: "conv-alpha" } }), snapshot),
    ).toBe("p-alpha");
    expect(
      alertProject(alert({ target: { kind: "conversation", id: "worker-1" } }), snapshot),
    ).toBe("p-beta");
    expect(
      alertProject(alert({ target: { kind: "conversation", id: "relay-run" } }), snapshot),
    ).toBeUndefined();
    expect(alertProject(alert({}), snapshot)).toBeUndefined();
    expect(alertProject(alert({}), undefined)).toBeUndefined();
    // A Factory alert names its spec's project, while that project is open.
    const spec = (projectId: string) =>
      alert({ target: { kind: "spec", projectId, specId: "spec-1" } });
    expect(alertProject(spec("p-alpha"), snapshot)).toBe("p-alpha");
    expect(alertProject(spec("p-closed"), snapshot)).toBeUndefined();
  });

  it("builds sections in order, groups by project newest first, and puts Other last", () => {
    const old = alert({
      source: "approval",
      dedupeKey: "live:approval:chat-run:chat-run#1",
      updatedAt: "2026-12-05T09:00:00.000Z",
    });
    const signIn = alert({ source: "provider", updatedAt: "2026-12-05T11:00:00.000Z" });
    const beta = alert({
      source: "approval",
      dedupeKey: "live:approval:worker-view:worker-view#3",
      target: { kind: "conversation", id: "worker-1" },
      updatedAt: "2026-12-05T10:30:00.000Z",
    });
    const info = alert({ source: "automation" });
    const sections = buildInbox([old, info, signIn, beta], snapshot);
    expect(sections.map((section) => [section.label, section.count])).toEqual([
      ["Needs you", 3],
      ["For your info", 1],
    ]);
    const needs = sections[0];
    expect(needs?.groups.map((group) => group.label)).toEqual(["beta", "alpha", "Other"]);
    expect(needs?.groups[1]?.items[0]?.approval?.route).toBe("chat");
    expect(inboxOrder(sections)).toEqual([beta.id, old.id, signIn.id, info.id]);
    expect(findInboxItem(sections, info.id)?.bucket).toBe("for-info");
    expect(findInboxItem(sections, "missing")).toBeUndefined();
    expect(findInboxItem(sections, null)).toBeUndefined();
    expect(buildInbox([], snapshot)).toEqual([]);
  });
});

describe("keyboard triage", () => {
  it("maps single keys and ignores modified or field keys", () => {
    expect(inboxCommand({ key: "j" })).toEqual({ type: "move", delta: 1 });
    expect(inboxCommand({ key: "ArrowDown" })).toEqual({ type: "move", delta: 1 });
    expect(inboxCommand({ key: "k" })).toEqual({ type: "move", delta: -1 });
    expect(inboxCommand({ key: "ArrowUp" })).toEqual({ type: "move", delta: -1 });
    expect(inboxCommand({ key: "Enter" })).toEqual({ type: "open" });
    expect(inboxCommand({ key: "o" })).toEqual({ type: "open" });
    expect(inboxCommand({ key: "a" })).toEqual({ type: "allow" });
    expect(inboxCommand({ key: "d" })).toEqual({ type: "deny" });
    expect(inboxCommand({ key: "e" })).toEqual({ type: "done" });
    expect(inboxCommand({ key: "u" })).toEqual({ type: "toggle-read" });
    expect(inboxCommand({ key: "x" })).toBeNull();
    expect(inboxCommand({ key: "j", metaKey: true })).toBeNull();
    expect(inboxCommand({ key: "a", ctrlKey: true })).toBeNull();
    expect(inboxCommand({ key: "d", altKey: true })).toBeNull();
    expect(inboxCommand({ key: "e", editable: true })).toBeNull();
  });

  it("moves within bounds and starts at either end", () => {
    const order = ["a", "b", "c"];
    expect(moveSelection(order, null, 1)).toBe("a");
    expect(moveSelection(order, null, -1)).toBe("c");
    expect(moveSelection(order, "a", 1)).toBe("b");
    expect(moveSelection(order, "c", 1)).toBe("c");
    expect(moveSelection(order, "a", -1)).toBe("a");
    expect(moveSelection([], "a", 1)).toBeNull();
  });

  it("keeps the selection in place when the selected alert leaves", () => {
    expect(reconcileSelection(["a", "b", "c"], ["a", "b", "c"], "b")).toBe("b");
    expect(reconcileSelection(["a", "b", "c"], ["a", "c"], "b")).toBe("c");
    expect(reconcileSelection(["a", "b", "c"], ["a", "b"], "c")).toBe("b");
    expect(reconcileSelection(["a"], ["x"], "z")).toBe("x");
    expect(reconcileSelection(["a"], ["a"], null)).toBeNull();
    expect(reconcileSelection(["a"], [], "a")).toBeNull();
  });

  it("turns commands into effects on the selected item", () => {
    const approval = alert({ source: "approval", dedupeKey: "live:approval:chat-run:chat-run#1" });
    const read = alert({ source: "automation", read: true });
    const sections = buildInbox([approval, read], snapshot);
    expect(inboxEffect({ type: "move", delta: 1 }, sections, null)).toEqual({
      type: "select",
      id: approval.id,
    });
    expect(inboxEffect({ type: "open" }, sections, null)).toEqual({ type: "none" });
    expect(inboxEffect({ type: "open" }, sections, read.id)).toMatchObject({ type: "open" });
    expect(inboxEffect({ type: "allow" }, sections, approval.id)).toMatchObject({
      type: "answer",
      answer: "allow",
    });
    expect(inboxEffect({ type: "deny" }, sections, approval.id)).toMatchObject({
      type: "answer",
      answer: "deny",
    });
    expect(inboxEffect({ type: "allow" }, sections, read.id)).toEqual({ type: "none" });
    expect(inboxEffect({ type: "done" }, sections, approval.id)).toEqual({ type: "none" });
    expect(inboxEffect({ type: "done" }, sections, read.id)).toMatchObject({ type: "dismiss" });
    expect(inboxEffect({ type: "toggle-read" }, sections, read.id)).toMatchObject({
      type: "mark-unread",
    });
    expect(inboxEffect({ type: "toggle-read" }, sections, approval.id)).toMatchObject({
      type: "mark-read",
    });
  });

  it("carries out each effect once and never answers an approval twice", () => {
    const handlers = {
      select: vi.fn(),
      open: vi.fn(),
      answer: vi.fn(),
      dismiss: vi.fn(),
      markRead: vi.fn(),
      markUnread: vi.fn(),
    };
    const approval = alert({ source: "approval", dedupeKey: "live:approval:chat-run:chat-run#1" });
    const [item] = buildInbox([approval], snapshot)[0]?.groups[0]?.items ?? [];
    if (!item?.approval) throw new Error("expected a live approval");
    applyInboxEffect({ type: "select", id: "x" }, handlers);
    applyInboxEffect({ type: "open", item }, handlers);
    applyInboxEffect({ type: "answer", item, approval: item.approval, answer: "allow" }, handlers);
    applyInboxEffect(
      { type: "answer", item, approval: item.approval, answer: "deny" },
      handlers,
      new Set([approval.id]),
    );
    applyInboxEffect({ type: "dismiss", item }, handlers);
    applyInboxEffect({ type: "mark-read", item }, handlers);
    applyInboxEffect({ type: "mark-unread", item }, handlers);
    applyInboxEffect({ type: "none" }, handlers);
    expect(handlers.select).toHaveBeenCalledWith("x");
    expect(handlers.open).toHaveBeenCalledWith(approval);
    expect(handlers.answer).toHaveBeenCalledTimes(1);
    expect(handlers.answer).toHaveBeenCalledWith(item, "allow");
    expect(handlers.dismiss).toHaveBeenCalledWith(approval.id);
    expect(handlers.markRead).toHaveBeenCalledWith(approval.id);
    expect(handlers.markUnread).toHaveBeenCalledWith(approval.id);
  });

  it("leaves keys to fields, menus, dialogs and focused buttons", () => {
    const inside = (match: string) => ({
      closest: (selector: string) => (selector.includes(match) ? {} : null),
    });
    expect(ownsInboxKeys(null, "j")).toBe(false);
    expect(ownsInboxKeys(inside("textarea"), "j")).toBe(true);
    expect(ownsInboxKeys(inside('[role="menu"]'), "e")).toBe(true);
    expect(ownsInboxKeys(inside("button"), "Enter")).toBe(true);
    expect(ownsInboxKeys(inside("button"), "j")).toBe(false);
  });

  it("handles only keys that do something to the selection", () => {
    const failed = alert({ source: "automation" });
    const sections = buildInbox([failed], snapshot);
    expect(keyboardEffect({ key: "x" }, sections, null)).toBeNull();
    expect(keyboardEffect({ key: "a" }, sections, failed.id)).toBeNull();
    expect(keyboardEffect({ key: "e" }, sections, failed.id)).toMatchObject({ type: "dismiss" });
    expect(keyboardEffect({ key: "j" }, [], null)).toEqual({ type: "select", id: null });
  });

  it("reports answer progress and failures without throwing", async () => {
    const approval = alert({ source: "approval", dedupeKey: "live:approval:chat-run:chat-run#1" });
    const [item] = buildInbox([approval], snapshot)[0]?.groups[0]?.items ?? [];
    if (!item) throw new Error("expected an item");
    const status = { start: vi.fn(), finish: vi.fn(), fail: vi.fn() };
    const api = {
      action: vi.fn(),
      orchestrationChatAction: vi.fn(async () => {
        throw new Error("This approval request is no longer pending");
      }),
    };
    await answerWithStatus(api, item, "allow", status);
    expect(status.start).toHaveBeenCalledWith(approval.id);
    expect(status.fail).toHaveBeenCalledWith("This approval request is no longer pending.");
    expect(status.finish).toHaveBeenCalledWith(approval.id);
    const plain = { ...item, approval: undefined } as unknown as typeof item;
    await answerWithStatus(api, plain, "deny", status);
    expect(status.start).toHaveBeenCalledTimes(1);
  });
});
