import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../core/index.js";
import { ChatNotice } from "./chat-notice.js";
import type { LiveStatus, TurnTiming } from "./chat-presentation.js";
import { activityIcon, ChatStatusRow } from "./chat-status-row.js";
import { ChatSteps, stepsLabel } from "./chat-steps.js";
import type { TimelineItem } from "./chat-timeline.js";
import { ChatTranscript, groupTranscriptTurns } from "./chat-transcript.js";
import { type Block, transcript as transcriptBlocks } from "./transcript.js";

const finished: TurnTiming = {
  key: "0",
  turn: 1,
  start: 0,
  end: 12_000,
  outcome: "finished",
  active: false,
};
const steps: Block[] = [
  {
    key: "1",
    type: "toolCall",
    text: "Docs\nfetch / completed",
    step: { title: "Docs", meta: "", kind: "fetch" },
    mcp: { server: "context7" },
  },
  {
    key: "2",
    type: "toolCall",
    text: "Shell\nexecute / failed",
    step: { title: "Shell", meta: "failed", kind: "execute" },
    mcp: {},
  },
  {
    key: "3",
    type: "permission",
    text: "allowed by user / rm",
    step: { title: "rm", meta: "allowed by user" },
  },
  { key: "4", type: "thought", text: "Checking <evidence>" },
  { key: "5", type: "prompt", text: "Worker finished", automatic: true },
  { key: "6", type: "note", text: "Session resumed" },
];

describe("step summary", () => {
  it("labels a turn by its outcome once finished and by its step count before", () => {
    expect(stepsLabel(3, finished)).toBe("Worked for 12s");
    expect(stepsLabel(1, { ...finished, active: true })).toBe("1 step");
    expect(stepsLabel(2, undefined)).toBe("2 steps");
    expect(stepsLabel(2, { key: "0", turn: 1, start: 0, active: false })).toBe("2 steps");
  });

  it("stays one closed line until opened, and a plain line when there is nothing to open", () => {
    const closed = renderToStaticMarkup(
      <ChatSteps id="s" steps={steps} timing={finished} expanded={false} onToggle={vi.fn()} />,
    );
    expect(closed).toMatch(/<button type="button" class="chat-steps-toggle" id="s"/);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('aria-controls="s-list"');
    expect(closed).not.toContain("<ol");
    expect(
      renderToStaticMarkup(
        <ChatSteps id="s" steps={[]} timing={finished} expanded={false} onToggle={vi.fn()} />,
      ),
    ).toBe('<p class="chat-steps chat-steps-summary">Worked for 12s</p>');
    const withAvatar = renderToStaticMarkup(
      <ChatSteps
        id="s"
        steps={[]}
        timing={finished}
        expanded={false}
        onToggle={vi.fn()}
        avatar={<span className="chat-agent-avatar" />}
      />,
    );
    expect(withAvatar).toBe(
      '<div class="chat-steps chat-agent-byline"><span class="chat-agent-avatar"></span><p class="chat-steps-summary">Worked for 12s</p></div>',
    );
  });

  it("lists every step as one plain row with its kind, attribution and search identity", () => {
    const html = renderToStaticMarkup(
      <ChatSteps id="s" steps={steps} expanded onToggle={vi.fn()} target={4} />,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html.match(/<li /g)).toHaveLength(6);
    expect(html).toContain('<span class="chat-step-title">Docs</span>');
    // A completed step says nothing more than its title; one that failed says so.
    expect(html).not.toContain("fetch / completed");
    expect(html).toContain('<span class="chat-step-meta">failed</span>');
    expect(html.match(/class="mcp-badge"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="MCP server: context7"');
    expect(html).toContain('aria-label="MCP server: Unknown"');
    expect(html).toContain('<span class="sr-only">Thinking: </span>');
    expect(html).toContain("Checking &lt;evidence&gt;");
    expect(html).toContain('<span class="sr-only">Update: </span>');
    expect(html).toContain('<span class="sr-only">Permission: </span>');
    expect(html).toContain(
      'class="chat-step search-match" data-type="thought" data-event-index="4" tabindex="-1"',
    );
    // No frames, headings or nested disclosures around individual steps.
    expect(html).not.toMatch(/<(details|article|pre|h\d)/);
  });
});

describe("notices and status", () => {
  it("announces errors, keeps other tones polite, and carries actions and details", () => {
    const error = renderToStaticMarkup(
      <ChatNotice tone="error" text="Connection failed">
        <button type="button">Retry</button>
      </ChatNotice>,
    );
    expect(error).toMatch(/class="chat-notice" data-tone="error" role="alert"/);
    expect(error).toContain('<div class="chat-notice-actions"><button type="button">Retry');
    const info = renderToStaticMarkup(
      <ChatNotice
        tone="info"
        label="Switched provider"
        text="Handed off"
        detail="Earlier work"
        eventIndex={7}
        className="search-match"
        tabIndex={-1}
      />,
    );
    expect(info).toContain('class="chat-notice search-match" data-tone="info"');
    expect(info).toContain('data-event-index="7" tabindex="-1" role="status"');
    expect(info).toContain('<span class="sr-only">Switched provider: </span>');
    expect(info).toContain("<summary>Details</summary><pre>Earlier work</pre>");
    expect(info).not.toContain("chat-notice-actions");
    expect(renderToStaticMarkup(<ChatNotice tone="warning" text="Careful" />)).toContain(
      'data-tone="warning" role="status"',
    );
  });

  it("shows the spotlight on its label and a timer while active, with its icon and no wheel", () => {
    const status: LiveStatus = {
      state: "executing",
      label: "Executing",
      active: true,
      detail: "Observed activity: Executing, 1 other operation",
    };
    const active = renderToStaticMarkup(<ChatStatusRow status={status} />);
    expect(active).toContain('class="chat-status" data-activity="executing"');
    expect(active).toContain('data-tooltip="Observed activity: Executing, 1 other operation"');
    // The label is the one live region; the spotlight on it is paint, so it is announced once.
    expect(active).toContain(
      '<span class="chat-status-label" data-spotlight="own" role="status" aria-live="polite" aria-atomic="true">Executing...</span>',
    );
    expect(active).not.toContain("wheel-spinner");
    expect(active).toMatch(/<span class="chat-status-visual" aria-hidden="true"><svg/);
    expect(active).toContain('class="chat-status-timer" role="timer" aria-live="off"');
    const stopping = renderToStaticMarkup(
      <ChatStatusRow
        status={{ ...status, state: "stopping", label: "Stopping" }}
        visible={false}
      />,
    );
    expect(stopping).toContain(">Stopping...</span>");
    expect(stopping).not.toContain("data-spotlight");
    expect(stopping).toContain('data-animate="false"');
    const still = renderToStaticMarkup(
      <ChatStatusRow status={{ ...status, state: "waiting_for_workers", active: false }} />,
    );
    expect(still).not.toContain("chat-status-timer");
    expect(still).not.toContain("data-spotlight");
    expect(still).not.toContain("...");
    expect(activityIcon("retrieving")).toBe("arrow--down");
    expect(activityIcon("working")).toBe("information");
  });
});

describe("transcript", () => {
  const items: TimelineItem[] = [
    {
      kind: "prompt",
      id: "t1:p",
      index: 0,
      turn: 1,
      at: "2026-01-01",
      block: { key: "0", type: "prompt", text: "$review this" },
    },
    { kind: "steps", id: "t1:s", steps: steps.slice(0, 1), timing: finished, live: false },
    {
      kind: "reply",
      id: "t1:m0",
      index: 2,
      at: "2026-01-01",
      block: { key: "2", type: "message", text: "**Done**" },
    },
    { kind: "note", id: "t1:m1", index: 3, block: { key: "3", type: "stderr", text: "warning" } },
    {
      kind: "note",
      id: "t1:m2",
      index: 4,
      block: { key: "4", type: "note", kind: "handoff", text: "Handed off", detail: "Summary" },
    },
    { kind: "revision", id: "revision:r1" },
    { kind: "revision", id: "revision:missing" },
    {
      kind: "prompt",
      id: "pending",
      block: { key: "pending", type: "prompt", text: "Next" },
      pending: true,
    },
    {
      kind: "approvals",
      id: "approvals",
      requests: [{ id: "p", runId: "r", toolCallId: "t", title: "rm -rf", kind: "execute" }],
    },
    {
      kind: "notice",
      id: "notice:failure",
      notice: { id: "failure", tone: "error", text: "Failed" },
    },
    { kind: "notice", id: "notice:project", notice: { id: "project", tone: "warning", text: "" } },
    {
      kind: "status",
      id: "status",
      status: {
        state: "working",
        label: "Working",
        active: true,
        detail: "Host activity: Working",
      },
    },
  ];
  const render = (overrides: Partial<Parameters<typeof ChatTranscript>[0]> = {}) =>
    renderToStaticMarkup(
      <ChatTranscript
        scrollKey="chat"
        active
        label="Conversation"
        items={items}
        openLink={vi.fn()}
        target={{ eventIndex: 2, serial: 1 }}
        promptContent={(text) => <mark>{text}</mark>}
        promptActions={() => <button type="button">Undo</button>}
        revision={(id) => (id === "r1" ? <p>2 files changed</p> : null)}
        noticeActions={(notice) =>
          notice.id === "failure" ? <button type="button">Retry</button> : null
        }
        noticeContent={(notice) => (notice.id === "project" ? <p>Set up Git</p> : undefined)}
        onAnswer={vi.fn()}
        {...overrides}
      />,
    );

  it("renders rows in the given order inside one labelled scroll container", () => {
    const html = render();
    expect(html).toMatch(/<div class="chat-transcript" role="log" aria-label="Conversation"/);
    expect([...html.matchAll(/data-kind="([a-z]+)" data-row="([^"]+)"/g)].map((m) => m[2])).toEqual(
      items.filter((item) => item.id !== "revision:missing").map((item) => item.id),
    );
    expect(html).toContain("<mark>$review this</mark>");
    expect(html).toContain(">Undo</button>");
    expect(html).toContain('class="event message search-match" data-event-index="2" tabindex="-1"');
    expect(html).toContain("<pre>warning</pre>");
    expect(html).toContain("<summary>Details</summary>");
    expect(html).toContain("<p>2 files changed</p>");
    expect(html).toContain(">Allow once</button>");
    expect(html).toContain(">Retry</button>");
    expect(html).toContain("<p>Set up Git</p>");
    expect(html).toContain(">Working...</span>");
    // Following the newest content: no jump control until the reader scrolls away.
    expect(html).not.toContain("Jump to latest");
  });

  it("marks a local echo as pending without Copy, time or actions", () => {
    const pending = render().match(/data-row="pending"[\s\S]*?<\/article>/)?.[0] ?? "";
    expect(pending).toContain('data-pending="true"');
    expect(pending).toContain(">Next</pre>");
    expect(pending).not.toContain("message-copy");
    expect(pending).not.toContain("<mark>");
  });

  it("offers earlier history, an empty state without conversation rows, and plain messages", () => {
    const earlier = render({ earlier: 12, onShowEarlier: vi.fn() });
    expect(earlier).toContain(">Show earlier activity</button>");
    expect(render()).not.toContain("Show earlier activity");
    const empty = render({ items: items.slice(-3), empty: <p>Give Code60 a task.</p> });
    expect(empty).toContain("Give Code60 a task.");
    expect(empty.indexOf("Give Code60 a task.")).toBeLessThan(empty.indexOf(">Failed<"));
    expect(render({ empty: <p>Give Code60 a task.</p> })).not.toContain("Give Code60 a task.");
    expect(render({ plain: true })).not.toContain("message-copy");
    expect(render({ plain: true })).toContain('data-plain="true"');
    expect(render({ plain: false })).not.toContain('data-plain="true"');
    // A conversation that has never been shown keeps its rows unrendered.
    expect(render({ active: false })).not.toContain('class="chat-row"');
    expect(render({ onAnswer: undefined })).not.toContain("Allow once");
  });

  it("shows agent notices and compactions in the one notice style, as plain text", () => {
    const html = render({
      target: undefined,
      items: [
        {
          kind: "note",
          id: "t1:m0",
          index: 1,
          block: {
            key: "1",
            type: "notice",
            text: "<b>Budget</b>",
            tone: "warning",
            detail: "Context is 90% full",
          },
        },
        {
          kind: "note",
          id: "t1:m1",
          index: 2,
          block: {
            key: "2",
            type: "compaction",
            text: "Could not compact the conversation context",
            tone: "error",
            detail: "refused",
          },
        },
      ],
    });
    expect(html).toContain('class="chat-notice" data-tone="warning" data-event-index="1"');
    expect(html).toContain("Agent notice: </span>");
    expect(html).toContain("&lt;b&gt;Budget&lt;/b&gt;");
    expect(html).not.toContain("<b>Budget</b>");
    expect(html).toContain("<pre>Context is 90% full</pre>");
    expect(html).toContain('data-tone="error" data-event-index="2" role="alert"');
    expect(html).toContain("Context compaction: </span>");
  });

  it("lets a recorded prompt be replaced, as by review feedback", () => {
    const html = render({
      promptReplacement: (item) => (item.turn === 1 ? <p>Feedback on Task</p> : undefined),
    });
    expect(html).toContain("<p>Feedback on Task</p>");
    expect(html).not.toContain("$review this");
    expect(html).toContain(">Next</pre>");
  });

  it("groups each user prompt and its following rows into a sticky turn and clamps user messages to 3 lines", () => {
    const turns = groupTranscriptTurns(items);
    expect(turns.map((turn) => [turn.key, turn.hasPrompt, turn.items.length])).toEqual([
      ["t1:p", true, 7],
      ["pending", true, 5],
    ]);
    const html = render();
    expect(html.match(/class="chat-turn"/g)).toHaveLength(2);
    expect(html.match(/data-sticky-prompt=""/g)).toHaveLength(2);
    expect(html).toContain('class="transcript-content user-prompt-text" data-clamped="true"');
  });
});

describe("agent stderr", () => {
  const event = (body: object) => ({ runId: "r", at: "2026-01-01", ...body }) as RunEvent;
  const stderr = (level?: "error" | "diagnostic") =>
    event({ type: "stderr", text: "[session/create] phase=resume", ...(level ? { level } : {}) });
  const level = (events: RunEvent[]) =>
    transcriptBlocks(events).find((block) => block.type === "stderr")?.level;
  const status = (value: string) => event({ type: "status", status: value });

  it("keeps the recorded level", () => {
    expect(level([stderr("error"), status("finished")])).toBe("error");
    expect(level([stderr("diagnostic"), status("failed")])).toBe("diagnostic");
    expect(level([stderr("diagnostic")])).toBe("diagnostic");
  });

  it("classifies older events by the run's next status", () => {
    for (const next of ["finished", "paused", "cancelled", "interrupted"])
      expect(level([stderr(), event({ type: "message", text: "x" }), status(next)])).toBe(
        "diagnostic",
      );
    for (const next of ["failed", "timed_out"])
      expect(level([stderr(), status(next), status("finished")])).toBe("error");
    // No status yet: the run is live or was cut short, so a real failure is never hidden.
    expect(level([status("finished"), stderr()])).toBe("error");
  });

  it("keeps older output of a failed handoff turn as an error", () => {
    const interrupted = (reason: string) =>
      event({ type: "status", status: "interrupted", reason });
    expect(
      level([stderr(), interrupted("the handoff session could not complete: agent exited")]),
    ).toBe("error");
    expect(level([stderr(), interrupted("the owning process is gone")])).toBe("diagnostic");
    expect(level([stderr(), status("interrupted")])).toBe("diagnostic");
  });

  it("shows older output followed by a pause as diagnostics, an accepted limit", () => {
    // A turn that failed while a pause was pending cannot be told apart from an ordinary
    // pause in older events; newer runs record level "error" for it.
    const paused = status("paused");
    expect(level([stderr(), paused])).toBe("diagnostic");
    expect(level([stderr("error"), paused])).toBe("error");
  });

  const render = (block: Block, target?: number) =>
    renderToStaticMarkup(
      <ChatTranscript
        scrollKey="chat"
        active
        label="Conversation"
        items={[{ kind: "note", id: "n", index: 3, block }]}
        openLink={vi.fn()}
        target={target === undefined ? undefined : { eventIndex: target, serial: 1 }}
      />,
    );
  const block = (level: "error" | "diagnostic"): Block => ({
    key: "3",
    type: "stderr",
    text: "agent output",
    level,
  });

  it("shows errors in red and diagnostics collapsed, both searchable", () => {
    const error = render(block("error"));
    expect(error).toContain('data-tone="error"');
    expect(error).toContain('<span class="sr-only">Error: </span>');
    expect(error).toContain("<pre>agent output</pre>");
    expect(error).not.toContain("<details");

    const diagnostic = render(block("diagnostic"));
    expect(diagnostic).toContain('data-tone="info"');
    expect(diagnostic).not.toContain('data-tone="error"');
    expect(diagnostic).toContain('<span class="sr-only">Diagnostics: </span>');
    expect(diagnostic).toContain('<div class="chat-notice-text">Diagnostics</div>');
    expect(diagnostic).toContain(
      '<details class="chat-notice-detail"><summary>Show output</summary><pre>agent output</pre>',
    );

    for (const level of ["error", "diagnostic"] as const) {
      const found = render(block(level), 3);
      expect(found).toContain('class="chat-notice search-match"');
      expect(found).toContain('data-event-index="3" tabindex="-1"');
    }
    // A search that lands on the diagnostics opens them.
    expect(render(block("diagnostic"), 3)).toContain('<details class="chat-notice-detail" open=""');
  });
});
