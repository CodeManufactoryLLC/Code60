import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AlertRecord, OrchestrationChat } from "../bridge/index.js";
import { buildInbox } from "./inbox-model.js";
import { type InboxAlerts, InboxPage, InboxRow, sourceLabel } from "./inbox-page.js";

const approvalAlert: AlertRecord = {
  id: "550e8400-e29b-41d4-a716-446655440001",
  dedupeKey: "live:approval:chat-run:chat-run#1",
  source: "approval",
  severity: "warning",
  title: "Approval needed: Fix tests",
  detail: "Stored detail is not shown when the live request is",
  target: { kind: "conversation", id: "chat-run" },
  read: false,
  createdAt: "2026-12-05T10:00:00.000Z",
  updatedAt: "2026-12-05T10:00:00.000Z",
};
const failedJob: AlertRecord = {
  id: "550e8400-e29b-41d4-a716-446655440002",
  source: "automation",
  severity: "error",
  title: "Scheduled job failed: Nightly",
  detail: "Exit code 1",
  target: { kind: "page", id: "automations" },
  read: true,
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
};

const snapshot = {
  chats: [
    {
      kind: "project",
      projectId: "p-alpha",
      run: {
        id: "chat-run",
        pending: [
          {
            id: "chat-run#1",
            runId: "chat-run",
            toolCallId: "t1",
            title: "npm test -- --run",
            kind: "execute",
          },
        ],
      },
    } as unknown as OrchestrationChat,
  ],
  runs: [],
  knownProjects: [
    {
      id: "p-alpha",
      instanceId: "p-alpha",
      unsaved: true as const,
      path: "/work/alpha",
      openedAt: "",
      loaded: { active: true, chatIds: ["chat-run"], workerIds: [] },
    },
  ],
};

function alertsState(items: AlertRecord[]): InboxAlerts {
  return {
    items,
    unreadCount: items.filter((item) => !item.read).length,
    error: "",
    markRead: vi.fn(async () => {}),
    markUnread: vi.fn(async () => {}),
    markAllRead: vi.fn(async () => {}),
    dismiss: vi.fn(async () => {}),
    clearRead: vi.fn(async () => {}),
  };
}

const api = { action: vi.fn(), orchestrationChatAction: vi.fn() };

describe("InboxPage", () => {
  it("renders both sections, project groups and the live approval", () => {
    const html = renderToStaticMarkup(
      <InboxPage
        api={api}
        snapshot={snapshot}
        alerts={alertsState([failedJob, approvalAlert])}
        active
        onOpenAlert={() => {}}
        initialSelected={approvalAlert.id}
      />,
    );
    expect(html).toContain("Needs you");
    expect(html).toContain("For your info");
    expect(html).toContain(">alpha</h3>");
    // The title says an approval is needed; the request under it is not headed again.
    expect(html).not.toContain("Approval needed / execute");
    expect(html).toContain("npm test -- --run");
    expect(html).not.toContain("Stored detail is not shown");
    expect(html).toContain(">Allow once</button>");
    expect(html).toContain(">Deny</button>");
    expect(html).toContain("Exit code 1");
    expect(html).toContain(">Mark unread</button>");
    expect(html).toContain(">Done</button>");
    expect(html).toContain('data-selected="true"');
    expect(html).not.toContain("<kbd>");
    expect(html.indexOf("Needs you")).toBeLessThan(html.indexOf("For your info"));
  });

  it("shows a script approval's script", () => {
    const [chat] = snapshot.chats;
    const pending = chat?.run?.pending[0];
    if (!chat?.run || !pending) throw new Error("expected the pending approval");
    const scripted = {
      ...snapshot,
      chats: [
        {
          ...chat,
          run: {
            ...chat.run,
            pending: [{ ...pending, kind: "other", script: "return await tools.docs__query({})" }],
          },
        } as unknown as OrchestrationChat,
      ],
    };
    const html = renderToStaticMarkup(
      <InboxPage
        api={api}
        snapshot={scripted}
        alerts={alertsState([approvalAlert])}
        active
        onOpenAlert={() => {}}
        initialSelected={approvalAlert.id}
      />,
    );
    expect(html).not.toContain("Approval needed / script");
    expect(html).toContain("return await tools.docs__query({})");
    expect(html).not.toContain("npm test -- --run");
    expect(html).toContain(">Allow once</button>");
  });

  it("offers Allow for this session only where the backend allows it (SEC-2.2.7)", () => {
    const [chat] = snapshot.chats;
    const pending = chat?.run?.pending[0];
    if (!chat?.run || !pending) throw new Error("expected the pending approval");
    expect(
      renderToStaticMarkup(
        <InboxPage
          api={api}
          snapshot={snapshot}
          alerts={alertsState([approvalAlert])}
          active
          onOpenAlert={() => {}}
          initialSelected={approvalAlert.id}
        />,
      ),
    ).not.toContain("Allow for this session");
    const eligible = {
      ...snapshot,
      chats: [
        {
          ...chat,
          run: { ...chat.run, pending: [{ ...pending, allowForSession: true }] },
        } as unknown as OrchestrationChat,
      ],
    };
    const html = renderToStaticMarkup(
      <InboxPage
        api={api}
        snapshot={eligible}
        alerts={alertsState([approvalAlert])}
        active
        onOpenAlert={() => {}}
        initialSelected={approvalAlert.id}
      />,
    );
    expect(html).toContain(">Allow for this session</button>");
    expect(html.indexOf(">Deny</button>")).toBeLessThan(html.indexOf(">Allow for this session<"));
    expect(html.indexOf(">Allow for this session<")).toBeLessThan(html.indexOf(">Allow once<"));
  });

  it("falls back to the stored detail when the approval is no longer live", () => {
    const html = renderToStaticMarkup(
      <InboxPage
        api={api}
        snapshot={undefined}
        alerts={alertsState([approvalAlert])}
        active={false}
        onOpenAlert={() => {}}
      />,
    );
    expect(html).toContain("Stored detail is not shown");
    expect(html).not.toContain("Allow once</button>");
    expect(html).toContain(">Mark read</button>");
    expect(html).not.toContain("inbox-group-title");
  });

  it("shows an empty state and load errors", () => {
    const alerts = { ...alertsState([]), error: "Could not load alerts." };
    const html = renderToStaticMarkup(
      <InboxPage api={api} snapshot={snapshot} alerts={alerts} active onOpenAlert={() => {}} />,
    );
    expect(html).toContain("Nothing needs you right now.");
    expect(html).toContain("Could not load alerts.");
  });

  it("disables approval buttons while an answer is in flight", () => {
    const [item] = buildInbox([approvalAlert], snapshot)[0]?.groups[0]?.items ?? [];
    if (!item) throw new Error("expected an item");
    const html = renderToStaticMarkup(
      <ul>
        <InboxRow item={item} selected={false} busy onSelect={() => {}} onEffect={() => {}} />
      </ul>,
    );
    expect(html.match(/disabled=""/g)?.length).toBe(2);
  });

  it("names alert sources for people", () => {
    expect(sourceLabel("provider")).toBe("Sign-in");
    expect(sourceLabel("agent-finished")).toBe("Agent-finished");
  });

  it("selects, opens, answers, marks and dismisses from the row controls", () => {
    const sections = buildInbox([approvalAlert, failedJob], snapshot);
    const items = sections.flatMap((section) => section.groups.flatMap((group) => group.items));
    const onSelect = vi.fn();
    const onEffect = vi.fn();
    const stop = { stopPropagation: vi.fn() };
    for (const item of items) {
      const row = InboxRow({ item, selected: false, busy: false, onSelect, onEffect });
      for (const click of clickHandlers(row)) click(stop);
    }
    expect(onSelect).toHaveBeenCalledWith(approvalAlert.id);
    expect(onSelect).toHaveBeenCalledWith(failedJob.id);
    expect(onEffect.mock.calls.map(([effect]) => [effect.type, effect.answer])).toEqual([
      ["open", undefined],
      ["answer", "deny"],
      ["answer", "allow"],
      ["open", undefined],
      ["mark-unread", undefined],
      ["dismiss", undefined],
    ]);
  });
});

/** Every onClick in a rendered element tree, outermost first. */
function clickHandlers(node: ReactNode): ((event: unknown) => void)[] {
  if (Array.isArray(node)) return node.flatMap(clickHandlers);
  if (!isValidElement<{ onClick?: (event: unknown) => void; children?: ReactNode }>(node))
    return [];
  const own = node.props.onClick ? [node.props.onClick] : [];
  return [...own, ...clickHandlers(node.props.children)];
}
