import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApplicationClient, DesktopRun, OrchestrationChat } from "../bridge/index.js";
import type { RunEvent, RunStatus, RunView } from "../core/index.js";
import { conversations, conversationTitle, reconcileDisclosure, workerLabel } from "./chats.js";
import { WorkerChat } from "./worker-chat.js";

const rows = (html: string) =>
  [...html.matchAll(/class="chat-row" data-kind="([a-z]+)"/g)].map((match) => match[1]);

const view = (id: string, status: RunStatus = "idle"): RunView => ({
  id,
  agent: "fake",
  branch: null,
  worktree: "/project",
  status,
  turns: 1,
  pending: [],
  stopping: false,
});
const chat = (id: string, workers: string[] = []): OrchestrationChat => ({
  run: view(id),
  directory: `/workspace/${id}`,
  error: null,
  events: [],
  workers,
  updates: { paused: false, pending: 0 },
});
const run = (id: string, status: RunStatus = "idle"): DesktopRun =>
  ({
    record: { id, agent: "fake", status, turns: 1, worktree: "/project", branch: null },
    view: view(id, status),
  }) as DesktopRun;
afterEach(() => vi.unstubAllGlobals());

describe("conversation hierarchy", () => {
  it("numbers untitled project chats per project independently of Relay", () => {
    const relay: OrchestrationChat = { ...chat("relay"), kind: "relay", conversationId: "relay" };
    const a: OrchestrationChat = { ...chat("a"), kind: "project", projectId: "p1" };
    const b: OrchestrationChat = { ...chat("b"), kind: "project", projectId: "p2" };
    const next: OrchestrationChat = { ...chat("c"), kind: "project", projectId: "p1" };
    const all = [relay, a, b, next];
    expect(conversationTitle(all, relay)).toBe("Relay");
    expect(conversationTitle(all, a)).toBe("Chat 1");
    expect(conversationTitle(all, b)).toBe("Chat 1");
    expect(conversationTitle(all, next)).toBe("Chat 2");
    expect(conversations(all, []).find((item) => item.id === next.run?.id)?.label).toBe(
      conversations([a, next], [])[1]?.label,
    );
  });
  it("uses titles and hides archived chats together with their recorded workers", () => {
    const archived = { ...chat("a", ["one", "bad"]), title: "Old work", archived: true };
    const active = { ...chat("b"), title: "Fix parser" };
    const runs = [run("one"), run("bad", "failed"), run("manual")];
    expect(conversations([archived, active], runs)).toEqual([
      { id: "b", label: "Fix parser", role: "orchestrator" },
      { id: "manual", label: "fake / manual", role: "worker" },
    ]);
    expect(archived.run?.id).toBe("a");
    // A hidden worker that is open stays reachable, and a visible owner still nests it.
    expect(conversations([archived, active], runs, "bad").map(({ id }) => id)).toEqual([
      "b",
      "bad",
      "manual",
    ]);
    expect(conversations([archived, { ...active, workers: ["one"] }], runs)).toContainEqual({
      id: "one",
      label: "fake / one",
      role: "worker",
      parentId: "b",
    });
  });
  it("hides workers a chat retired by a rewind or restart, and earlier Relay generations", () => {
    const owner = { ...chat("a", ["kept"]), retiredWorkers: ["rewound", "kept"] };
    const runs = [run("kept"), run("rewound", "cancelled"), run("manual")];
    expect(conversations([owner], runs).map(({ id }) => id)).toEqual(["a", "kept", "manual"]);
    expect(conversations([owner], runs, "rewound").map(({ id }) => id)).toEqual([
      "a",
      "kept",
      "rewound",
      "manual",
    ]);
    const relay = { ...chat("r", ["current"]), kind: "relay" as const, conversationId: "c1" };
    const relayRun = (id: string, conversationId: string) =>
      ({ ...run(id), relay: { conversationId } }) as DesktopRun;
    const relayRuns = [
      relayRun("current", "c1"),
      relayRun("earlier", "c1"),
      relayRun("lost", "c2"),
    ];
    expect(conversations([relay], relayRuns).map(({ id }) => id)).toEqual(["r", "current", "lost"]);
    expect(conversations([relay], relayRuns, "earlier").map(({ id }) => id)).toContain("earlier");
  });
  it("nests only known owned workers and includes unfinished manual and historical runs once", () => {
    expect(
      conversations(
        [chat("a", ["one", "missing"]), chat("b", ["two", "one"])],
        [run("one"), run("manual"), run("two"), run("history", "failed")],
      ),
    ).toEqual([
      { id: "a", label: "Chat 1", role: "orchestrator" },
      { id: "one", label: "fake / one", role: "worker", parentId: "a" },
      { id: "b", label: "Chat 2", role: "orchestrator" },
      { id: "two", label: "fake / two", role: "worker", parentId: "b" },
      { id: "manual", label: "fake / manual", role: "worker" },
      { id: "history", label: "fake / istory", role: "worker" },
    ]);
  });
  it("hides finished workers unless a current orchestrator owns them", () => {
    const archived = { ...chat("old", ["archived"]), archived: true };
    const finished = (id: string) => run(id, "finished");
    expect(
      conversations(
        [chat("a", ["owned"]), archived],
        [finished("owned"), finished("archived"), finished("manual"), run("failed", "failed")],
      ).map(({ id }) => id),
    ).toEqual(["a", "owned", "failed"]);
    const live = finished("live");
    if (live.view) live.view.status = "running";
    expect(conversations([], [live]).map(({ id }) => id)).toEqual(["live"]);
    expect(conversations([], [finished("manual")], "manual").map(({ id }) => id)).toEqual([
      "manual",
    ]);
  });
  it("names workers by the role the orchestrator assigned", () => {
    const owner = { ...chat("a", ["one", "two"]), workerLabels: { one: "Parser fix" } };
    expect(conversations([owner], [run("one"), run("two")])).toEqual([
      { id: "a", label: "Chat 1", role: "orchestrator" },
      { id: "one", label: "Parser fix", role: "worker", parentId: "a" },
      { id: "two", label: "fake / two", role: "worker", parentId: "a" },
    ]);
    const archived = { ...owner, archived: true };
    expect(conversations([archived], [run("one")], "one")).toEqual([
      { id: "one", label: "Parser fix", role: "worker" },
    ]);
    expect(workerLabel([owner], run("one"))).toBe("Parser fix");
    expect(workerLabel([owner], run("two"))).toBe("fake / two");
  });
  it("shows workers at the root after owner replacement or loss, without inferring ownership", () => {
    const unavailable = { ...chat("old", ["one"]), run: null };
    expect(conversations([unavailable, chat("new")], [run("one")]).at(-1)).toEqual({
      id: "one",
      label: "fake / one",
      role: "worker",
    });
  });
  it("removes previous-project children while retaining app-wide orchestrators", () => {
    const chats = [chat("a", ["one"])];
    expect(conversations(chats, []).map(({ id }) => id)).toEqual(["a"]);
    expect(conversations(chats, [run("other-project")]).map(({ id }) => id)).toEqual([
      "a",
      "other-project",
    ]);
  });
  it("preserves manual collapse until a new worker appears and drops obsolete parents", () => {
    const initial = conversations([chat("a", ["one"])], [run("one")]);
    expect([...reconcileDisclosure({}, initial, new Set(["a", "gone"]))]).toEqual([]);
    expect([...reconcileDisclosure({ a: ["one"] }, initial, new Set(["a"]))]).toEqual(["a"]);
    const next = conversations([chat("a", ["one", "two"])], [run("one"), run("two")]);
    expect([...reconcileDisclosure({ a: ["one"] }, next, new Set(["a"]))]).toEqual([]);
  });
});

describe("embedded worker chat", () => {
  const render = (
    worker: DesktopRun,
    events: RunEvent[] = [],
    orchestrated = true,
    label?: string,
  ) => {
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    return renderToStaticMarkup(
      <WorkerChat
        api={{} as ApplicationClient}
        run={worker}
        {...(label === undefined ? {} : { label })}
        orchestrated={orchestrated}
        events={events}
        active
        request={undefined}
        loading={false}
        historyError={undefined}
        onRetry={() => {}}
        notice={<p role="status">Worker project readiness</p>}
      />,
    );
  };
  it("reads project and isolation notices inside the transcript, above the composer", () => {
    const html = render(run("one"));
    expect(html.indexOf("Worker project readiness")).toBeGreaterThan(
      html.indexOf('class="chat-transcript"'),
    );
    expect(html.indexOf("This agent works directly in your folder.")).toBeGreaterThan(
      html.indexOf("Worker project readiness"),
    );
    expect(html.indexOf("This agent works directly in your folder.")).toBeLessThan(
      html.indexOf('class="chat-composer"'),
    );
    expect(html).not.toMatch(/class="(error|warning)-banner/);
    expect(html).toMatch(/<\/section><\/div><\/main>$/);
  });
  it("says when a Relay worker is exploratory and never merged automatically", () => {
    const relay = {
      conversationId: "relay",
      generation: 1,
      taskId: "task",
      targetId: "target",
      cwd: "/work/a",
      workspaceMode: "worktree" as const,
    };
    const note = "Exploratory worker: its changes stay in its worktree and are never merged";
    expect(render({ ...run("one"), relay: { ...relay, exploratory: true } })).toContain(note);
    expect(render({ ...run("one"), relay })).not.toContain(note);
  });
  it("reads read failures as a notice with its retry, and shows loading only without history", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    const html = renderToStaticMarkup(
      <WorkerChat
        api={{} as ApplicationClient}
        run={run("one", "failed")}
        orchestrated={false}
        events={[]}
        active
        request={undefined}
        loading
        historyError="Could not read history"
        onRetry={() => {}}
      />,
    );
    expect(html).toContain("Loading…");
    expect(html).toMatch(/data-tone="error"[^>]*role="alert"/);
    expect(html).toContain("Could not read history");
    expect(html).toContain(">Retry reads</button>");
    expect(html).not.toContain("Orchestrator worker");
  });
  it.each([true, false])(
    "renders Markdown replies for live and historical workers (%s)",
    (historical) => {
      const worker = run("one", historical ? "finished" : "idle");
      if (historical) delete worker.view;
      const events: RunEvent[] = [
        { runId: "one", at: "2026-01-01", type: "prompt", turn: 1, text: "**literal user**" },
        { runId: "one", at: "2026-01-01", type: "message", text: "# Result\n\n**Bo" },
        { runId: "one", at: "2026-01-01T00:00:30Z", type: "message", text: "ld** and `code`" },
      ];
      const html = render(worker, events);
      expect(html).toContain("<h1>Result</h1>");
      expect(html).toContain("<strong>Bold</strong>");
      expect(html).toContain("<code>code</code>");
      expect(html).toMatch(/<pre[^>]*>\*\*literal user\*\*<\/pre>/);
      expect(html.match(/aria-label="Copy message"/g)).toHaveLength(2);
      expect(html.toLowerCase().match(/datetime="2026-01-01t00:00:00.000z"/g)).toHaveLength(2);
      expect(html.toLowerCase()).not.toContain('datetime="2026-01-01t00:00:30.000z"');
    },
  );
  it.each([true, false])(
    "summarizes tool activity for owned/manual and historical workers (%s)",
    (orchestrated) => {
      const html = render(
        run("one", "finished"),
        [
          {
            runId: "one",
            at: "2026-01-01",
            type: "toolCall",
            toolCallId: "t1",
            title: "Snapshot",
            kind: "other",
            status: "completed",
            mcp: { server: "playwright" },
          },
        ],
        orchestrated,
      );
      // Tool calls are one collapsed summary; attribution is read when it is opened.
      expect(rows(html)[0]).toBe("steps");
      expect(html).toContain(">1 step</span>");
      expect(html).not.toContain("Snapshot");
    },
  );
  it("keeps conversation controls and allow-all identity without popup window controls", () => {
    const html = render(run("one"));
    expect(html).toContain('class="orchestration-chat-page worker-chat-page');
    expect(html).toContain('class="sr-only">fake / one</h2>');
    expect(html).toContain("Orchestrator worker");
    expect(html).toContain('aria-label="Current provider: fake"');
    expect(html).not.toContain("Code60 auto-approval");
    expect(html).toContain('aria-label="Chat composer"');
    expect(html).toContain('aria-label="Message"');
    expect(html).not.toContain('role="dialog"');
    for (const label of ["Minimize chat", "Close chat", "full screen"])
      expect(html).not.toContain(label);
  });
  it("keeps permissions, Stop, copy, timing, and collapsed activity", () => {
    const worker = run("one", "waiting");
    if (worker.view)
      worker.view.pending = [
        { id: "permission", runId: "one", toolCallId: "tool", kind: "execute", title: "Run tests" },
      ];
    const events = [
      { type: "prompt", turn: 1, text: "task" },
      { type: "thought", text: "thinking" },
      { type: "message", text: "reply" },
    ].map((event) => ({ runId: "one", at: "2026-01-01T00:00:00Z", ...event })) as RunEvent[];
    const html = render(worker, events);
    expect(html).toContain('aria-label="Stop"');
    expect(html).toContain(">Allow once</button>");
    // The same order and styles as every other chat: no per-row activity boxes.
    expect(rows(html)).toEqual([
      "prompt",
      "steps",
      "reply",
      "approvals",
      "notice",
      "notice",
      "status",
    ]);
    expect(html).toContain(">1 step</span>");
    expect(html).not.toContain("thinking");
    expect(html).toContain(">Waiting for approval...</span>");
    expect(html).not.toContain("<details");
    expect(html.match(/aria-label="Copy message"/g)).toHaveLength(2);
  });
  it("keeps the actual worker title as an accessible heading", () => {
    expect(render(run("one"), [], true, "Test writer")).toMatch(
      /<h2[^>]*class="sr-only"[^>]*>Test writer<\/h2>/,
    );
    expect(render(run("one"))).toMatch(/<h2[^>]*class="sr-only"[^>]*>fake \/ one<\/h2>/);
  });
  it("keeps deleted-worktree sessions visible but inactive", () => {
    const worker = run("one", "finished");
    worker.record.discardedAt = "2026-01-01";
    const html = render(worker);
    expect(html).toContain("Its worktree was deleted.");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain('aria-label="Send"');
  });
});
