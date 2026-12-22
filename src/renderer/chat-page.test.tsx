import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  type ApplicationClient,
  type DesktopRun,
  type OrchestrationChat,
  type Review,
  type ReviewSummary,
  signInRequiredMessage,
} from "../bridge/index.js";
import type { RunEvent, RunStatus, RunView } from "../core/index.js";
import { ChangedFilesStore, changeSources } from "./changed-files.js";
import type { ChatAttachment } from "./chat-draft.js";
import { attachmentFields, ChatPage } from "./chat-page.js";

const draftAttachments = vi.hoisted(() => ({ value: undefined as unknown[] | undefined }));
vi.mock("./chat-draft.js", async (original) => {
  const actual = await original<typeof import("./chat-draft.js")>();
  return {
    ...actual,
    useChatDraft(...args: Parameters<typeof actual.useChatDraft>) {
      const draft = actual.useChatDraft(...args);
      return draftAttachments.value
        ? { ...draft, attachments: draftAttachments.value as ChatAttachment[] }
        : draft;
    },
  };
});

import { MessageCopy } from "./message-controls.js";
import { OpenPageContext } from "./open-page.js";

const run = (id: string, status: RunStatus): RunView => ({
  id,
  agent: "fake",
  branch: null,
  worktree: "/project",
  status,
  turns: 1,
  pending: [],
  stopping: false,
});
const plan = (title: string) => ({
  id: "00000000-0000-4000-8000-000000000001",
  chatId: "orchestrator",
  project: "/project",
  revision: 1,
  proposalRevision: 1,
  title,
  state: "draft" as const,
  completed: 0,
  total: 1,
});
const worker = (id: string, status: RunStatus): DesktopRun =>
  ({ record: { id }, view: run(id, status) }) as DesktopRun;
/** The app shell's page opener, when a test renders inside it. */
const shell: { openPage?: ((page: string) => void) | undefined } = {};
function render(
  status: RunStatus,
  workers: string[],
  runs: DesktopRun[],
  events: RunEvent[] = [],
  reviews: ReviewSummary[] = [],
  database: string | null = "/db",
  turns = 1,
  runChanges: Partial<RunView> = {},
  chatChanges: Partial<OrchestrationChat> = {},
  selectionPending = false,
  changes?: ComponentProps<typeof ChatPage>["changes"],
) {
  return renderToStaticMarkup(
    <OpenPageContext.Provider value={shell.openPage}>
      <ChatPage
        api={{} as ApplicationClient}
        chat={
          {
            run: { ...run("orchestrator", status), turns, ...runChanges },
            activity: {
              state:
                status === "waiting"
                  ? "waiting_for_approval"
                  : status === "running"
                    ? "working"
                    : runs.some(
                          (worker) =>
                            workers.includes(worker.record.id) &&
                            ["queued", "running", "waiting"].includes(
                              worker.view?.status ?? "idle",
                            ),
                        )
                      ? "waiting_for_workers"
                      : "idle",
              label: "",
              source: "host",
              declaration: null,
              otherOperations: 0,
              workerCount: workers.length,
              active: status === "running",
              urgent: status === "waiting",
            },
            workers,
            updates: { paused: true, pending: 1 },
            ...chatChanges,
          } as OrchestrationChat
        }
        events={events}
        database={database}
        active={!selectionPending}
        selectionPending={selectionPending}
        runs={runs}
        reviews={reviews}
        notice={<p role="status">Project readiness</p>}
        changes={changes}
      />
    </OpenPageContext.Provider>,
  );
}

/** What the real composer offers, read from its markup. */
function input(html: string) {
  const composer = html.slice(html.indexOf('class="chat-composer"'));
  return {
    disabled: /<textarea[^>]*\sdisabled=""/.test(composer),
    canSend: /class="chat-composer"[^>]*data-can-send="true"/.test(html),
    canStop: composer.includes('aria-label="Stop"'),
  };
}
/** The kinds of the transcript rows, in reading order. */
const rows = (html: string) =>
  [...html.matchAll(/class="chat-row" data-kind="([a-z]+)"/g)].map((match) => match[1]);
const event = (body: object) => ({ runId: "orchestrator", at: "2026-01-01", ...body }) as RunEvent;
const responding = {
  state: "responding",
  label: "Responding",
  source: "observed",
  declaration: null,
  otherOperations: 0,
  workerCount: 0,
  active: true,
  urgent: false,
} as const;

describe("orchestration chat contract", () => {
  it("shows the backend queue in the composer, held and failed, and never as sent bubbles", () => {
    const queued = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        text: "QUEUED_FAILED_TEXT",
        command: "review",
        files: [{ name: "a.md", text: "x" }],
        queuedAt: 1,
        state: "failed" as const,
        error: "Command $review no longer exists",
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        text: "QUEUED_HELD_TEXT",
        queuedAt: 2,
        state: "held" as const,
      },
    ];
    const html = render("running", [], [], [], [], "/db", 1, {}, { queued, queueHeld: true });
    const composer = html.slice(html.indexOf('class="chat-composer"'));
    const tray = composer.slice(0, composer.indexOf("<textarea"));
    expect(tray).toContain('aria-label="Queued messages"');
    expect(tray).toContain("2 queued messages, held.");
    expect(tray).toContain(">Resume queue<");
    expect(tray).toContain(">Clear all<");
    expect(tray).toContain(">$review<");
    expect(tray).toContain(">1 attachment<");
    expect(tray).toContain(">Held<");
    expect(tray).toMatch(/role="alert">Not sent: Command \$review no longer exists</);
    expect(tray).toContain('aria-label="Edit queued message 1"');
    expect(tray).toContain('aria-label="Send queued message 2 now"');
    expect(tray.indexOf("QUEUED_FAILED_TEXT")).toBeLessThan(tray.indexOf("QUEUED_HELD_TEXT"));
    // Queued text appears in the tray only, never in the transcript.
    expect(html.split(">QUEUED_HELD_TEXT<")).toHaveLength(2);
    expect(html.split(">QUEUED_FAILED_TEXT<")).toHaveLength(2);
    expect(input(html)).toMatchObject({ disabled: false, canSend: true, canStop: true });
    expect(composer).toContain('aria-label="Queue"');
    expect(composer).toContain('aria-label="Send now"');
    const idle = render("idle", [], [], [], [], "/db", 1, {}, { queued: [] });
    expect(idle).not.toContain("Queued messages");
    expect(idle).not.toContain('aria-label="Queue"');
  });
  it("puts Attach files first at the bottom left and disables it without a session", () => {
    const html = render("idle", [], []);
    const controls = html.slice(html.indexOf('aria-label="Session information"'));
    expect(controls.indexOf('aria-label="Attach files"')).toBeGreaterThan(-1);
    expect(controls.indexOf('aria-label="Attach files"')).toBeLessThan(
      controls.indexOf('aria-label="Model'),
    );
    const disabled = /<button[^>]*aria-label="Attach files"[^>]*disabled=""/;
    expect(html).not.toMatch(disabled);
    expect(render("idle", [], [], [], [], null)).toMatch(disabled);
  });
  it("puts Export transcript after Attach files and enables it once there is a message", () => {
    const empty = render("idle", [], []);
    const disabled = /<button[^>]*aria-label="Export transcript"[^>]*disabled=""/;
    expect(empty.indexOf('aria-label="Export transcript"')).toBeGreaterThan(
      empty.indexOf('aria-label="Attach files"'),
    );
    expect(empty).toMatch(disabled);
    const said = render("idle", [], [], [event({ type: "prompt", turn: 1, text: "Go" })]);
    expect(said).toContain('aria-label="Export transcript"');
    expect(said).not.toMatch(disabled);
  });
  it("lists files with code references and offers Send for attachment-only drafts", () => {
    const reference = {
      reviewId: "b6555384-79d3-4e54-98ba-a1b262c1a6d1",
      revisionId: "73810d58-9e5c-4ad7-af25-930a42df1330",
    };
    draftAttachments.value = [
      { reference, label: "Saved code" },
      { kind: "file", name: "notes.md", text: "FILE_BODY" },
    ];
    try {
      const html = render("idle", [], []);
      expect(html).toContain('aria-label="Attachments"');
      expect(html).toContain('aria-label="Remove notes.md"');
      expect(html).toContain('aria-label="Remove Saved code"');
      expect(html).toContain("Send attachments");
      expect(html).not.toContain("FILE_BODY");
    } finally {
      draftAttachments.value = undefined;
    }
    expect(attachmentFields([])).toEqual({});
    expect(
      attachmentFields([
        { reference, label: "Saved code" },
        { kind: "file", name: "notes.md", text: "body" },
      ]),
    ).toEqual({ references: [reference], files: [{ name: "notes.md", text: "body" }] });
  });
  it("keeps a pending selection visible and inert with its existing transcript and composer", () => {
    const html = render("idle", [], [], [], [], "/db", 1, {}, {}, true);
    const main = html.match(/<main[^>]*>/)?.[0];
    expect(main).toContain('inert=""');
    expect(main).toContain('data-navigation-pending="true"');
    expect(main).toContain('aria-busy="true"');
    expect(main).not.toContain("hidden=");
    expect(html).toContain('class="chat-transcript"');
    expect(html).toContain('class="chat-composer"');
  });

  it("gives only the on-screen conversation a text field", () => {
    const page = (hidden: boolean) =>
      renderToStaticMarkup(
        <ChatPage
          api={{} as ApplicationClient}
          chat={{ run: run("orchestrator", "idle"), workers: [] } as unknown as OrchestrationChat}
          events={[]}
          database="/db"
          active={!hidden}
          hidden={hidden}
          runs={[]}
        />,
      );
    expect(page(false)).toContain("<textarea");
    expect(page(true)).not.toContain("<textarea");
    expect(page(true)).toContain('class="chat-composer"');
  });

  it("renders the column as transcript then composer, with nothing below the composer", () => {
    const html = render("running", [], [], [event({ type: "prompt", turn: 1, text: "Go" })]);
    expect(html.indexOf('class="chat-transcript"')).toBeLessThan(
      html.indexOf('class="chat-composer"'),
    );
    expect(html).toMatch(/<\/section><\/div><\/main>$/);
    expect(html).not.toContain("cds-aichat");
    expect(html).not.toMatch(/class="(error|warning)-banner/);
  });

  it("reads each turn as prompt, steps, reply, and always ends with the live status", () => {
    const events = [
      event({ type: "prompt", turn: 1, text: "Inspect" }),
      event({ type: "message", text: "Reply so far" }),
      event({ type: "thought", text: "Checking evidence" }),
      event({ type: "toolCall", toolCallId: "t", title: "Read", kind: "read", status: "pending" }),
    ];
    const html = render("running", [], [], events, [], "/db", 1, {
      pending: [{ id: "p", runId: "orchestrator", toolCallId: "t", title: "Read", kind: "read" }],
    });
    expect(rows(html)).toEqual(["prompt", "steps", "reply", "approvals", "notice", "status"]);
    expect(html).toContain(">2 steps</span>");
    // Details stay closed until asked for; the summary alone marks their place.
    expect(html).not.toContain("Checking evidence");
    expect(html).toMatch(/class="chat-steps-toggle"[^>]*aria-expanded="false"/);
    expect(html).toContain("Approval needed / read");
  });

  it("shows exactly one live status row, last, for every active state", () => {
    const events = [event({ type: "prompt", turn: 1, text: "Go" })];
    for (const status of ["running", "waiting"] as const) {
      const html = render(status, [], [], events);
      expect(rows(html).at(-1)).toBe("status");
      expect(html.match(/class="chat-status"/g)).toHaveLength(1);
    }
    expect(render("running", [], [], events)).toContain('data-activity="working"');
    expect(render("running", [], [], events)).toContain('class="chat-status-timer"');
    const streaming = render("running", [], [], events, [], "/db", 1, {}, { activity: responding });
    expect(streaming).toContain(">Responding...</span>");
    expect(input(streaming).canStop).toBe(true);
    expect(render("idle", [], [], events)).not.toContain('class="chat-status"');
  });

  it("omits the stale PID warning in restored chats but preserves actual failures", () => {
    const reason = "the owning process (PID 12345) is gone";
    for (const error of [null, reason]) {
      const html = render(
        "interrupted",
        [],
        [],
        [],
        [],
        "/db",
        1,
        { reason },
        {
          restored: true,
          error,
        },
      );
      expect(html).not.toContain(reason);
      expect(html).not.toContain('data-tone="error"');
      expect(html).toContain('class="chat-composer"');
    }
    const failed = render(
      "interrupted",
      [],
      [],
      [],
      [],
      "/db",
      1,
      { reason: "Provider connection failed" },
      { restored: true },
    );
    expect(failed).toMatch(/data-tone="error"[^>]*role="alert"/);
    expect(failed).toContain("Provider connection failed");
  });

  it.each(["finished", "failed", "cancelled", "timed_out", "interrupted"] as const)(
    "omits stopped-chat controls and warnings for %s chats, including restored tasks",
    (status) => {
      for (const restored of [false, true]) {
        const html = render(
          status,
          [],
          [],
          [],
          [],
          "/db",
          1,
          {},
          {
            restored,
            taskId: "saved-task",
          },
        );
        expect(html).not.toContain("New session");
        expect(html).not.toContain("Continue task");
        expect(html).not.toContain("Saved chat is stopped");
        expect(html).not.toContain("Previous workers are history only");
        expect(input(html)).toEqual({ disabled: false, canSend: true, canStop: false });
      }
    },
  );

  it("reads Relay connection failure and history-saving warnings as transcript notices", () => {
    const html = render(
      "failed",
      [],
      [],
      [],
      [],
      null,
      1,
      {},
      {
        kind: "relay",
        conversationId: "relay",
        historySaving: "unavailable",
        error: "Connection failed",
      },
    );
    expect(html).not.toContain('aria-label="Relay actions"');
    expect(html).toContain(">Retry</button>");
    expect(html).toContain("Connection failed");
    expect(html).toContain("History not saved");
    expect(html).not.toContain("New session");
    expect(rows(html)).toEqual(["notice", "notice", "notice"]);
    expect(html.indexOf(">Retry</button>")).toBeLessThan(html.indexOf('class="chat-composer"'));
  });

  it("renders Relay with an accessible screen-reader heading and no visible chat header bar", () => {
    const html = renderToStaticMarkup(
      <ChatPage
        api={{} as ApplicationClient}
        chat={{
          kind: "relay",
          conversationId: "relay",
          title: "Relay",
          directory: "/relay",
          workers: [],
          run: run("relay", "idle"),
          events: [],
          error: null,
          updates: { paused: false, pending: 0 },
        }}
        events={[]}
        database={null}
        active
        runs={[]}
      />,
    );
    expect(html).toMatch(/<h1[^>]*class="sr-only"[^>]*>Relay<\/h1>/);
    expect(html).not.toContain("content-page-heading");
    expect(html).not.toContain("Rename chat: Relay");
    expect(html).not.toContain('class="chat-title');
    expect(html).not.toContain("$ for commands");
  });

  it("puts timers beside the chat title only for the visible owner, leaving the composer clear", () => {
    const chat = {
      title: "Release",
      schedules: [
        {
          scheduleId: "sched-0000000a",
          owner: { kind: "chat", id: "orchestrator" },
          name: "Check deployment",
          brief: "Review deployment logs",
          when: "every 1 hour",
          paused: true,
          onlyIfChanged: false,
          projects: [],
          setAt: "2026-12-17T12:00:00.000Z",
          setBy: "agent",
          quietSkips: 0,
        },
      ],
    } satisfies Partial<OrchestrationChat>;
    const html = render("idle", [], [], [], [], "/db", 1, {}, chat);
    const header = html.slice(0, html.indexOf("</header>"));
    expect(header).toContain(">Release</h1>");
    expect(header).toContain('aria-label="Timers (1)"');
    expect(header).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain("Check deployment");
    expect(html).not.toContain("chat-composer-tray");
    expect(render("idle", [], [], [], [], "/db", 1, {}, chat, true)).not.toContain("Timers (1)");
  });

  it("reads project requirements inside the transcript, after the conversation", () => {
    const html = render("idle", [], [], [event({ type: "prompt", turn: 1, text: "Hello" })]);
    expect(html.indexOf("Project readiness")).toBeGreaterThan(html.indexOf(">Hello</pre>"));
    expect(html.indexOf("Project readiness")).toBeLessThan(html.indexOf('class="chat-composer"'));
    expect(html.slice(0, html.indexOf('class="chat-transcript"'))).not.toContain(
      "Project readiness",
    );
  });

  it("does not duplicate plan tabs with chat-header plan buttons", () => {
    const html = render("idle", [], [], [], [], "/db", 1, {}, { plans: [plan("A new plan")] });
    expect(html).not.toContain('class="chat-plans');
    expect(html).not.toContain('aria-label="Plans"');
    expect(html).not.toContain("Plan · A new plan");
    expect(html).not.toContain('class="orchestration-chat-heading');
  });

  it("shows the connecting status in the transcript and the empty prompt only once ready", () => {
    for (const status of ["queued", "running"] as const) {
      const html = render(status, [], [], [], [], "/db", 0);
      expect(html).toContain(">Connecting...</span>");
      expect(rows(html).at(-1)).toBe("status");
      expect(html).not.toContain("<img");
    }
    const ready = render("idle", [], [], [], [], "/db", 0);
    expect(ready).not.toContain('class="chat-status"');
  });

  it("does not flash the empty prompt before a connected chat snapshot arrives", () => {
    const html = renderToStaticMarkup(
      <ChatPage
        api={{} as ApplicationClient}
        chat={undefined}
        events={[]}
        database="/db"
        active
        runs={[]}
      />,
    );
    expect(html).not.toContain("New session");
  });

  it("renders only agent replies as Markdown, including adjacent streamed chunks", () => {
    const events = [
      event({ type: "prompt", turn: 1, text: "**literal user**" }),
      event({ type: "message", text: "## Result\n\n**Bo" }),
      event({ type: "message", text: "ld** and `code`" }),
    ];
    const html = render("idle", [], [], events);
    expect(html).toContain("<h2>Result</h2>");
    expect(html).toContain("<strong>Bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toMatch(/<pre[^>]*>\*\*literal user\*\*<\/pre>/);
    expect(html.match(/aria-label="Copy message"/g)).toHaveLength(2);
    expect(rows(html)).toEqual(["prompt", "reply", "notice"]);
    expect(events[1]).toMatchObject({ text: "## Result\n\n**Bo" });
  });

  it("disables chat controls without a database even when a run is still reported", () => {
    for (const status of ["idle", "running"] as const) {
      const html = render(status, [], [], [], [], null);
      expect(input(html).disabled).toBe(true);
      expect(input(html).canSend).toBe(false);
      expect(html).not.toContain("page-selector-rename");
      expect(html).not.toContain(">Connect to database</button>");
    }
  });

  it("summarizes a finished turn once, above its reply, with no live status left behind", () => {
    const events = [
      event({ type: "prompt", turn: 1, at: "2026-11-08T12:00:00.000Z", text: "Check" }),
      event({ type: "thought", at: "2026-11-08T12:00:01.000Z", text: "Checking evidence" }),
      event({ type: "message", at: "2026-11-08T12:00:02.000Z", text: "All good." }),
    ];
    const active = render("running", [], [], events);
    expect(active).toContain(">1 step</span>");
    expect(active).not.toContain("Worked for");
    const completed = render(
      "idle",
      [],
      [],
      [
        ...events,
        event({ type: "turnEnd", turn: 1, at: "2026-11-08T12:00:12.000Z", stopReason: "end_turn" }),
      ],
    );
    expect(rows(completed)).toEqual(["prompt", "steps", "reply", "notice"]);
    expect(completed).toContain(">Worked for 12s</span>");
    expect(completed.indexOf("Worked for 12s")).toBeLessThan(completed.indexOf("All good."));
    expect(completed).not.toContain('class="chat-status"');
    expect(completed).not.toContain("<hr");
  });

  it("does not attach a reconnected review to coincident turn numbers in another chat", () => {
    const review: ReviewSummary = {
      id: "review",
      version: 1,
      project: "/project",
      title: "Saved task",
      originChatId: "old-chat",
      chatId: "orchestrator",
      turn: 1,
      workers: [{ runId: "worker", label: "Worker" }],
      revisions: [],
      submissions: [
        {
          id: "batch",
          revisionId: "revision",
          commentIds: ["comment"],
          state: "delivered",
          deliveredChatId: "old-chat",
          deliveredTurn: 1,
        },
      ],
    };
    const events = [event({ type: "prompt", turn: 1, text: "Unrelated new request" })];
    const html = render("idle", [], [], events, [review]);
    expect(html).toMatch(/<pre[^>]*>Unrelated new request<\/pre>/);
    expect(html).not.toContain('aria-label="Your review feedback"');
    const batch = review.submissions[0];
    if (!batch) throw new Error("Missing batch");
    batch.deliveredChatId = "orchestrator";
    const delivered = render("idle", [], [], events, [review]);
    expect(delivered).toContain('aria-label="Your review feedback"');
    expect(delivered).toContain("View submitted feedback");
    expect(delivered).not.toContain('class="chat-reviews');
  });

  it("shows concurrent owned workers while updates are paused without changing own controls", () => {
    const html = render(
      "idle",
      ["one", "two"],
      [worker("one", "running"), worker("two", "waiting"), worker("unrelated", "running")],
    );
    expect(html).toContain(">Monitoring subagents...</span>");
    expect(html).toContain("2 subagents: waiting for approval");
    expect(html).not.toContain("Automatic worker updates are paused");
    expect(html).not.toContain("Resume updates");
    expect(input(html)).toEqual({ disabled: false, canSend: true, canStop: false });
  });

  it("removes delegated activity after failure, cancellation or idle, and isolates selection", () => {
    const runs = [worker("one", "failed"), worker("two", "cancelled"), worker("three", "idle")];
    expect(render("idle", ["one", "two", "three"], runs)).not.toContain('class="chat-status"');
    expect(render("idle", [], [worker("other-chat", "running")])).not.toContain(
      'class="chat-status"',
    );
  });

  it("keeps the own approval wait active with its own Stop action", () => {
    const html = render("waiting", [], []);
    expect(html).toContain(">Waiting for approval...</span>");
    expect(input(html).canStop).toBe(true);
  });

  it("does not offer text Copy for empty or attachment-only source", () => {
    expect(renderToStaticMarkup(<MessageCopy text="" />)).toBe("");
  });
  it("uses an accessible icon-only Copy control for nonempty source", () => {
    const html = renderToStaticMarkup(<MessageCopy text="exact source" />);
    expect(html).toContain('aria-label="Copy message"');
    expect(html).toContain("<svg");
    expect(html).not.toContain(">Copy<");
    expect(html).not.toContain("exact source");
  });
  it("places a relative timestamp immediately before Copy without live clock announcements", () => {
    const at = new Date(Date.now() - 180000).toISOString();
    const html = renderToStaticMarkup(<MessageCopy text="exact source" at={at} />);
    expect(html).toMatch(/<time[^>]*datetime="[^"]+"[^>]*aria-live="off"[^>]*>3m ago<\/time>/i);
    expect(html.indexOf("<time")).toBeLessThan(html.indexOf("<button"));
    expect(html).toContain('class="message-copy-glyph');
    expect(html).not.toContain("data-clicked");
  });
  it("keeps missing or invalid message times explicit instead of inventing a receipt time", () => {
    for (const at of [undefined, "invalid timestamp"]) {
      const html = renderToStaticMarkup(<MessageCopy text="source" at={at} visible={false} />);
      expect(html).toContain("Time unavailable");
      expect(html).not.toMatch(/datetime=/i);
      expect(html).not.toContain("NaN");
    }
  });
  it("retains original prompt and first-chunk timestamps across streaming and replay", () => {
    const events = [
      event({ at: "2026-01-01T00:00:00Z", type: "prompt", turn: 1, text: "user source" }),
      event({ at: "2026-01-01T00:00:01Z", type: "message", text: "first" }),
      event({ at: "2026-01-01T00:00:30Z", type: "message", text: " later" }),
    ];
    for (const source of [events, structuredClone(events)]) {
      const html = render("idle", [], [], source).toLowerCase();
      expect(html).toContain('datetime="2026-01-01t00:00:00.000z"');
      expect(html).toContain('datetime="2026-01-01t00:00:01.000z"');
      expect(html).not.toContain('datetime="2026-01-01t00:00:30.000z"');
    }
  });

  it("keeps Copy outside user text and automatic prompts out of user bubbles", () => {
    const html = render(
      "idle",
      [],
      [],
      [
        event({ type: "prompt", turn: 1, text: "user source" }),
        event({ type: "message", text: "assistant source" }),
        event({ type: "prompt", turn: 2, text: "worker update", origin: "automatic" }),
      ],
    );
    expect(html).toMatch(/<pre[^>]*>user source<\/pre><div class="message-copy">/);
    expect(html).toMatch(
      /<div class="chat-markdown"><p>assistant source<\/p><\/div><\/div><div class="message-copy">/,
    );
    // The automatic prompt is a step of its own turn, never a second "You" message.
    expect(rows(html)).toEqual(["prompt", "reply", "steps", "notice"]);
    expect(html.match(/aria-label="You"/g)).toHaveLength(1);
    expect(html.match(/aria-label="Copy message"/g)).toHaveLength(2);
  });

  it("places provider metadata inside the composer", () => {
    const html = render("idle", [], []);
    const composer = html.slice(html.indexOf('class="chat-composer"'));
    expect(composer).toContain('aria-label="Current provider: fake"');
    expect(composer).toContain('class="chat-prompt-controls');
    expect(html.slice(0, html.indexOf('class="chat-composer"'))).not.toContain("fake");
  });

  it("allows drafting while connecting and offers Retry for failed project chats", () => {
    const connecting = render("queued", [], [], [], [], "/db", 0);
    expect(input(connecting)).toEqual({ disabled: false, canSend: true, canStop: false });
    const failed = render("failed", [], [], [], [], "/db", 1, {}, { error: "Session crashed" });
    expect(failed).toContain("Session crashed");
    expect(failed).toContain(">Retry</button>");
  });

  it("offers Open Providers beside Retry when the provider needs sign-in", () => {
    const signIn = signInRequiredMessage("claude");
    const plain = render("failed", [], [], [], [], "/db", 1, {}, { error: signIn });
    // Outside the app shell there is no page to open, so only the retry shows.
    expect(plain).not.toContain("Open Providers");
    const opened: string[] = [];
    shell.openPage = (page) => opened.push(page);
    const html = render("failed", [], [], [], [], "/db", 1, {}, { error: signIn });
    shell.openPage = undefined;
    expect(html).toContain(signIn);
    expect(html).toContain(">Open Providers</button>");
    expect(html).toContain(">Retry</button>");
    expect(html.indexOf("Open Providers")).toBeLessThan(html.indexOf(">Retry</button>"));
    const ordinary = render("failed", [], [], [], [], "/db", 1, {}, { error: "Session crashed" });
    expect(ordinary).not.toContain("Open Providers");
  });

  it("offers Accept plan and Undo recovery as notices with their actions", () => {
    const html = render(
      "idle",
      [],
      [],
      [],
      [],
      "/db",
      1,
      {},
      {
        plans: [plan("Refactor auth")],
        checkpoint: { id: "c", turn: 1, phase: "undoing" },
      },
    );
    expect(html).toContain("Plan ready for review: Refactor auth");
    expect(html).toContain(">Accept plan</button>");
    expect(html).toContain("Undo needs recovery");
    expect(html).toContain(">Resume</button>");
    expect(html.indexOf(">Resume</button>")).toBeLessThan(html.indexOf('class="chat-composer"'));
  });

  it("reads provider handoffs and agent errors in place, and plain notes as steps", () => {
    const html = render(
      "idle",
      [],
      [],
      [
        event({ type: "prompt", turn: 1, text: "Inspect auth" }),
        event({ type: "message", text: "Inspected auth." }),
        event({ type: "note", text: "Internal activity note" }),
        event({
          type: "note",
          kind: "handoff",
          text: "Handed off from Claude to Codex.",
          detail: "Summary of earlier work: Inspect auth",
        }),
        event({ type: "stderr", text: "provider warning" }),
      ],
    );
    expect(rows(html)).toEqual(["prompt", "steps", "reply", "note", "note", "notice"]);
    expect(html).toContain('<span class="sr-only">Switched provider: </span>');
    expect(html).toContain("Handed off from Claude to Codex.");
    expect(html).toContain("<summary>Details</summary>");
    expect(html).toContain("Summary of earlier work: Inspect auth");
    expect(html).toContain("<pre>provider warning</pre>");
    expect(html).not.toContain("Internal activity note");
  });

  it("shows agent stderr as Error or Diagnostics by its level or the run's next status", () => {
    const shown = (...events: object[]) => {
      const html = render(
        "idle",
        [],
        [],
        [event({ type: "prompt", turn: 1, text: "Go" }), ...events.map(event)],
      );
      const diagnostics = html.includes('<span class="sr-only">Diagnostics: </span>');
      const error = html.includes('<span class="sr-only">Error: </span>');
      expect(diagnostics !== error).toBe(true);
      expect(html).toContain("<pre>[idle-compaction] skip</pre>");
      return diagnostics ? "Diagnostics" : "Error";
    };
    const output = { type: "stderr", text: "[idle-compaction] skip" };
    expect(shown({ ...output, level: "error" }, { type: "status", status: "finished" })).toBe(
      "Error",
    );
    expect(shown({ ...output, level: "diagnostic" })).toBe("Diagnostics");
    // Older events carry no level.
    for (const status of ["finished", "paused"])
      expect(shown(output, { type: "status", status })).toBe("Diagnostics");
    for (const status of ["failed", "timed_out"])
      expect(shown(output, { type: "status", status })).toBe("Error");
    expect(shown(output)).toBe("Error");
  });

  it("offers Undo only on the latest request", () => {
    const html = render(
      "idle",
      [],
      [],
      [
        event({ type: "prompt", turn: 1, text: "First" }),
        event({ type: "prompt", turn: 2, text: "Second" }),
      ],
      [],
      "/db",
      2,
      {},
      { checkpoint: { id: "c", turn: 2, phase: "active" } },
    );
    expect(html.match(/class="[^"]*message-undo/g)).toHaveLength(1);
    expect(html.indexOf("message-undo")).toBeGreaterThan(html.indexOf(">Second</pre>"));
  });

  it("offers no Apply to project, Undo apply, Recover or resolve actions in the chat", () => {
    const chatChanges = vi.fn();
    const html = renderToStaticMarkup(
      <ChatPage
        api={{ chatChanges } as unknown as ApplicationClient}
        chat={
          {
            run: run("orchestrator", "idle"),
            integration: { project: "/project", revision: 1 },
            workers: [],
          } as unknown as OrchestrationChat
        }
        events={[]}
        database="/db"
        active
        runs={[]}
      />,
    );
    for (const text of ["Apply to project", "Undo apply", ">Recover<", "Ask orchestrator"])
      expect(html).not.toContain(text);
    expect(html).not.toMatch(/working tree|project folder/);
    expect(chatChanges).not.toHaveBeenCalled();
  });

  describe("changes tag", () => {
    const reviewId = "00000000-0000-4000-8000-000000000010";
    const revisionId = "00000000-0000-4000-8000-000000000020";
    const change = (path: string, counts?: [number, number]) => ({
      key: `w:${path}`,
      runId: "w",
      path,
      oldPath: path,
      status: "modified" as const,
      fingerprint: "f",
      ...(counts
        ? { additions: counts[0], deletions: counts[1] }
        : { lineCountsUnavailable: true }),
    });
    const review = {
      version: 1,
      format: 1,
      id: reviewId,
      project: "/project",
      title: "Task",
      originChatId: "orchestrator",
      chatId: "orchestrator",
      turn: 1,
      workers: [{ runId: "w", label: "Claude" }],
      revisions: [
        {
          id: revisionId,
          at: "2026-12-01T00:00:00Z",
          files: [change("a.ts", [100, 30]), change("b.ts", [20, 4]), change("c.png")],
          errors: [],
        },
      ],
      comments: [],
      submissions: [],
      reviewed: {},
    } as Review;
    const summaries: ReviewSummary[] = [
      {
        id: reviewId,
        version: 1,
        project: "/project",
        title: "Task",
        chatId: "orchestrator",
        originChatId: "orchestrator",
        turn: 1,
        workers: review.workers,
        submissions: [],
        revisions: [{ id: revisionId, at: "2026-12-01T00:00:00Z", fileCount: 3 }],
      },
    ];
    async function loaded() {
      const store = new ChangedFilesStore({ readReview: async () => review });
      store.sync("/project", changeSources(summaries));
      await vi.waitFor(() =>
        expect([...store.snapshot().entries.values()].every((entry) => "review" in entry)).toBe(
          true,
        ),
      );
      return store;
    }

    it("sits directly above the composer with the conversation's Changes tab totals", async () => {
      const store = await loaded();
      const onOpen = vi.fn();
      const html = render("idle", [], [], [], summaries, "/db", 1, {}, {}, false, {
        store,
        reviews: summaries,
        project: "/project",
        onOpen,
      });
      expect(html).toContain(
        'aria-label="View changes: 3 files, 120 lines added, 34 lines removed, line counts unavailable for 1 file"',
      );
      expect(html).toContain(">+120</span>");
      expect(html).toContain(">−34</span>");
      expect(html.indexOf('class="chat-transcript"')).toBeLessThan(
        html.indexOf('class="chat-changes-tag"'),
      );
      expect(html).toMatch(
        /class="chat-changes-tag"><button[\s\S]*?<\/button><\/div><section[^>]*class="chat-composer"/,
      );
    });

    it("is hidden with no changed files and in Relay", async () => {
      const store = await loaded();
      const changes = { store, reviews: summaries, project: "/project", onOpen: () => {} };
      const empty = new ChangedFilesStore({ readReview: async () => review });
      expect(
        render("idle", [], [], [], [], "/db", 1, {}, {}, false, {
          ...changes,
          store: empty,
          reviews: [],
        }),
      ).not.toContain("chat-changes-tag");
      expect(
        render(
          "idle",
          [],
          [],
          [],
          summaries,
          null,
          1,
          {},
          { kind: "relay", conversationId: "relay" },
          false,
          changes,
        ),
      ).not.toContain("chat-changes-tag");
    });
  });
});

describe("limit stops", () => {
  const limitText = "Turn 1 stopped at the output token limit. The session is still open.";
  const turn = (outcome?: string) => [
    event({ type: "prompt", turn: 1, text: "Write it all" }),
    event({ type: "message", text: "Partial answer" }),
    event({
      type: "turnEnd",
      turn: 1,
      stopReason: "max_tokens",
      ...(outcome ? { outcome } : {}),
    }),
  ];

  it("shows the limit as neutral information with Continue, never as a failure", () => {
    const html = render("idle", [], [], turn("limited"));
    const notice = html.slice(
      html.lastIndexOf('<div class="chat-notice"', html.indexOf(limitText)),
      html.indexOf(limitText),
    );
    expect(html).toContain(limitText);
    expect(notice).toContain('data-tone="info"');
    expect(notice).not.toContain('role="alert"');
    expect(html).toContain(">Continue</button>");
    expect(html).toContain("(Stopped at a limit)");
    expect(html).not.toContain('data-tone="error"');
  });

  it("withholds Continue while the run is not idle", () => {
    expect(render("running", [], [], turn("limited"))).not.toContain(limitText);
  });

  it("renders a legacy limit turn as it did before", () => {
    for (const legacy of [turn(), turn("failed")]) {
      const html = render("idle", [], [], legacy);
      expect(html).not.toContain("stopped at the");
      expect(html).not.toContain(">Continue</button>");
      expect(html).toContain("(failed)");
    }
  });
});
