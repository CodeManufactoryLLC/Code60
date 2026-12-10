import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../core/index.js";
import { ChatSteps } from "./chat-steps.js";
import { eventRows } from "./events.js";
import { transcript } from "./transcript.js";

const runId = "run-1";
const at = "2026-12-09T10:00:00.000Z";
const execute = (status: string): RunEvent => ({
  runId,
  at,
  type: "toolCall",
  toolCallId: "t1",
  title: "code60_execute",
  kind: "other",
  status,
  // What the provider reported: the script server, never the servers the script reached.
  mcp: { server: "code60_script" },
});
const call = (
  index: number,
  tool: string,
  status: Extract<RunEvent, { type: "scriptCall" }>["status"],
  extra: { toolCallId?: string; server?: string; durationMs?: number } = { toolCallId: "t1" },
): RunEvent => ({
  runId,
  at,
  type: "scriptCall",
  script: "s1",
  index,
  server: "docs",
  tool,
  status,
  ...extra,
});
const events: RunEvent[] = [
  execute("in_progress"),
  call(0, "search", "in_progress"),
  call(0, "search", "ok", { toolCallId: "t1", durationMs: 12 }),
  call(1, "read-page", "in_progress"),
  call(1, "read-page", "error", { toolCallId: "t1", server: "tracker", durationMs: 3 }),
  execute("completed"),
];

describe("a script's tool calls", () => {
  it("sit under the script's step, one row per call in its latest state", () => {
    const blocks = transcript(events);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "toolCall",
      step: { title: "code60_execute", meta: "other / completed" },
      calls: [
        { key: "s1:0", server: "docs", tool: "search", status: "ok" },
        { key: "s1:1", server: "tracker", tool: "read-page", status: "error" },
      ],
    });
    const html = renderToStaticMarkup(
      <ChatSteps id="s" steps={blocks} expanded onToggle={vi.fn()} />,
    );
    // One step in the count; the calls are a list inside it.
    expect(html).toContain("<span>1 step</span>");
    expect(html).toContain('<ol class="chat-step-calls" aria-label="Tool calls this script made">');
    expect(html.match(/class="chat-step-call"/g)).toHaveLength(2);
    expect(html).toContain(
      '<span class="chat-step-title">search</span><span class="chat-step-meta">done</span>',
    );
    expect(html).toContain(
      '<span class="chat-step-title">read-page</span><span class="chat-step-meta">failed</span>',
    );
    // Each call names the server Code60 called.
    expect(html).toContain('aria-label="MCP server: docs"');
    expect(html).toContain('aria-label="MCP server: tracker"');
    expect(html).toContain('aria-label="MCP server: code60_script"');
  });

  it("show a call that is still running", () => {
    const [block] = transcript(events.slice(0, 2));
    expect(block?.calls).toEqual([
      { key: "s1:0", server: "docs", tool: "search", status: "in_progress" },
    ]);
    expect(
      renderToStaticMarkup(
        <ChatSteps id="s" steps={block ? [block] : []} expanded onToggle={vi.fn()} />,
      ),
    ).toContain('<span class="chat-step-meta">running</span>');
  });

  it("show as steps of their own when the script could not be tied to a tool call", () => {
    const blocks = transcript([
      execute("in_progress"),
      call(0, "search", "in_progress", {}),
      call(0, "search", "ok", {}),
      // Names a tool call this transcript never saw.
      call(1, "read-page", "cancelled", { toolCallId: "gone" }),
    ]);
    expect(blocks.map((block) => [block.type, block.step, block.mcp, block.calls])).toEqual([
      [
        "toolCall",
        { title: "code60_execute", meta: "other / in_progress" },
        { server: "code60_script" },
        undefined,
      ],
      ["scriptCall", { title: "search", meta: "done" }, { server: "docs" }, undefined],
      ["scriptCall", { title: "read-page", meta: "cancelled" }, { server: "docs" }, undefined],
    ]);
    const html = renderToStaticMarkup(
      <ChatSteps id="s" steps={blocks} expanded onToggle={vi.fn()} />,
    );
    expect(html).toContain('<span class="sr-only">Script tool call: </span>');
    expect(html).not.toContain("chat-step-calls");
  });

  it("fill the Events table's Server column with the server Code60 called", () => {
    const rows = eventRows([{ record: { id: runId, agent: "code60" } }], { [runId]: events });
    expect(rows.map((row) => [row.type, row.status, row.server, row.toolCallId])).toEqual([
      ["toolCall", "in_progress", "code60_script", "t1"],
      ["scriptCall", "in_progress", "docs", "t1"],
      ["scriptCall", "ok", "docs", "t1"],
      ["scriptCall", "in_progress", "docs", "t1"],
      ["scriptCall", "error", "tracker", "t1"],
      ["toolCall", "completed", "code60_script", "t1"],
    ]);
    expect(JSON.parse(rows[2]?.details ?? "{}")).toEqual({
      script: "s1",
      index: 0,
      toolCallId: "t1",
      server: "docs",
      tool: "search",
      status: "ok",
      durationMs: 12,
    });
    // A call that was never tied to a tool call has an empty ID, not "undefined".
    const loose = eventRows([{ record: { id: runId, agent: "code60" } }], {
      [runId]: [call(0, "search", "ok", {})],
    });
    expect(loose[0]?.toolCallId).toBe("");
  });
});
