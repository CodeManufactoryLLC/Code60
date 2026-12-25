import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RunEvent } from "../core/index.js";
import { ChatPlan, planSummary, planTracker, type ShownPlan } from "./chat-plan.js";
import { liveStatus } from "./chat-presentation.js";
import { chatTail } from "./chat-timeline.js";
import { ChatTranscript } from "./chat-transcript.js";
import { transcriptBuilder } from "./transcript.js";

type Entry = Extract<RunEvent, { type: "plan" }>["entries"][number];
const event = (body: Record<string, unknown>): RunEvent =>
  ({ runId: "run", at: "2026-12-24T00:00:00.000Z", ...body }) as RunEvent;
const entry = (content: string, status: Entry["status"] = "pending"): Entry => ({
  content,
  status,
  priority: "medium",
});
const plan = (...entries: Entry[]) => event({ type: "plan", entries });
const prompt = (turn: number, automatic = false) =>
  event({ type: "prompt", turn, text: "Go", ...(automatic ? { origin: "automatic" } : {}) });
const message = (text: string) => event({ type: "message", text });
const working = liveStatus({ run: { status: "running", turns: 1, stopping: false } });

describe("plan tracker", () => {
  it("shows the newest plan, replacing the whole plan on each update", () => {
    const track = planTracker();
    const events = [prompt(1), plan(entry("One"), entry("Two"))];
    expect(track(events)?.entries.map((e) => e.content)).toEqual(["One", "Two"]);
    const next = [...events, plan(entry("Two", "completed"))];
    expect(track(next)).toEqual({ index: 2, entries: [entry("Two", "completed")] });
  });

  it("returns the same plan object until a plan event changes it", () => {
    const track = planTracker();
    const events = [prompt(1), plan(entry("One"))];
    const first = track(events);
    expect(track(events)).toBe(first);
    expect(track([...events, message("text")])).toBe(first);
    expect(track([...events, message("text"), plan(entry("One"))])).not.toBe(first);
  });

  it("clears on an empty plan and on the person's next prompt, not an automatic one", () => {
    const track = planTracker();
    const events = [prompt(1), plan(entry("One"))];
    expect(track([...events, plan()])).toBeUndefined();
    const fresh = planTracker();
    expect(fresh([...events, prompt(2, true)])).toBeDefined();
    expect(fresh([...events, prompt(2, true), prompt(3)])).toBeUndefined();
  });

  it("reads from the start again when the events are not an extension", () => {
    const track = planTracker();
    expect(track([prompt(1), plan(entry("Old"))])?.entries[0]?.content).toBe("Old");
    expect(track([prompt(5)])).toBeUndefined();
    expect(track([prompt(5), plan(entry("New"))])?.entries[0]?.content).toBe("New");
  });

  it("counts omitted entries in the summary", () => {
    const shown: ShownPlan = {
      index: 0,
      entries: [entry("A", "completed"), entry("B", "in_progress")],
      omitted: 3,
    };
    expect(planSummary(shown)).toBe("Plan, 1 of 5 done");
    expect(planTracker()([event({ type: "plan", entries: [entry("A")], omitted: 3 })])).toEqual({
      index: 0,
      entries: [entry("A")],
      omitted: 3,
    });
  });
});

describe("plan in the transcript", () => {
  it("never splits a streamed reply and leaves the rows unchanged", () => {
    const build = transcriptBuilder();
    const events = [prompt(1), message("Hello ")];
    const before = build(events);
    // A plan between chunks changes no row, so memoized rows keep their props.
    expect(build([...events, plan(entry("One"))])).toBe(before);
    const after = build([...events, plan(entry("One")), message("world")]);
    expect(after.map((block) => [block.type, block.text])).toEqual([
      ["prompt", "Go"],
      ["message", "Hello world"],
    ]);
  });

  it("sits after the session notices and before the live status, open while live", () => {
    const shown = planTracker()([prompt(1), plan(entry("One"))]);
    const items = chatTail({
      events: [],
      live: working,
      notices: [{ id: "n", tone: "info", text: "Note" }],
      plan: shown,
    });
    expect(items.map((item) => item.kind)).toEqual(["notice", "plan", "status"]);
    expect(items[1]).toMatchObject({ live: true });
    // After the turn the plan stays, last, as its summary.
    expect(chatTail({ events: [], live: null, plan: shown })).toEqual([
      { kind: "plan", id: "plan", plan: shown, live: false },
    ]);
    expect(chatTail({ events: [], live: working }).map((item) => item.kind)).toEqual(["status"]);
  });

  it("renders in the chat transcript beside the status row", () => {
    const shown = planTracker()([prompt(1), plan(entry("Read the issue", "in_progress"))]);
    const html = renderToStaticMarkup(
      <ChatTranscript
        scrollKey="chat"
        active
        label="Chat"
        items={chatTail({ events: [], live: working, plan: shown })}
        openLink={async () => true}
      />,
    );
    expect(html).toMatch(
      /data-kind="plan".*aria-label="Agent plan".*Read the issue.*data-kind="status"/s,
    );
  });
});

describe("plan display", () => {
  const shown: ShownPlan = {
    index: 3,
    entries: [
      { content: "Read the issue", priority: "high", status: "completed" },
      { content: "Write tests", priority: "medium", status: "in_progress" },
      { content: "<b>Ship</b> [it](javascript:alert(1))", priority: "low", status: "pending" },
    ],
  };
  const render = (live: boolean, value = shown) =>
    renderToStaticMarkup(<ChatPlan id="chat:plan" plan={value} live={live} />);

  it("lists each entry with its status icon and status text while live", () => {
    const html = render(true);
    expect(html).toContain('aria-label="Agent plan"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="chat:plan-list"');
    expect(html).toContain(
      '<ol id="chat:plan-list" class="chat-steps-list" aria-label="Plan, 1 of 3 done"',
    );
    const rows = html.match(/<li [^>]*data-status="[a-z_]+"/g) ?? [];
    expect(rows.map((row) => row.match(/data-status="([a-z_]+)"/)?.[1])).toEqual([
      "completed",
      "in_progress",
      "pending",
    ]);
    expect(html).toMatch(/Done: <\/span><span class="chat-step-title">Read the issue/);
    expect(html).toMatch(/In progress: <\/span><span class="chat-step-title">Write tests/);
    expect(html).toContain("To do: </span>");
    expect(html).toContain("high priority");
    // Icons are decorative; the status is read as text.
    expect(html.match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(4);
  });

  it("shows untrusted entry text as text, never as markup", () => {
    const html = render(true);
    expect(html).toContain("&lt;b&gt;Ship&lt;/b&gt; [it](javascript:alert(1))");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<a ");
  });

  it("collapses to its summary once the turn ends", () => {
    const html = render(false);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Plan, 1 of 3 done");
    expect(html).not.toContain("<ol");
  });

  it("names entries left out past the cap", () => {
    expect(render(true, { ...shown, omitted: 4 })).toContain("4 more not shown");
    expect(render(true)).not.toContain("more not shown");
  });
});
