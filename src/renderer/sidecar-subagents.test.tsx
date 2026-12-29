import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { SidecarSubagents, subagentsForChat } from "./sidecar-subagents.js";

function elements(node: ReactNode, out: ReactElement<Record<string, unknown>>[] = []) {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, out);
  } else if (isValidElement<Record<string, unknown>>(node)) {
    out.push(node);
    elements(node.props.children as ReactNode, out);
  }
  return out;
}

describe("subagentsForChat", () => {
  it("lists dispatched subagents for a project chat in order, excluding retired workers", () => {
    const chat = {
      id: "c1",
      kind: "project",
      projectId: "p1",
      workers: ["w1", "w2", "w3"],
      retiredWorkers: ["w2"],
      workerLabels: { w1: "Backend worker" },
      run: { id: "c1", status: "idle", pending: [] },
    } as unknown as OrchestrationChat;
    const runs = [
      {
        record: {
          id: "w1",
          agent: "codex",
          status: "running",
          handle: { name: "calm-fox", animal: "fox", color: "blue" },
        },
        view: { status: "running", pending: [] },
      },
      { record: { id: "w2", agent: "claude", status: "finished" } },
      {
        record: { id: "w3", agent: "claude", status: "idle" },
        view: { status: "waiting", pending: [{ id: "perm-1" }] },
      },
    ] as unknown as DesktopRun[];

    const items = subagentsForChat(chat, runs, [chat]);
    expect(items).toEqual([
      {
        id: "w1",
        label: "Backend worker",
        handle: { name: "calm-fox", animal: "fox", color: "blue" },
        working: true,
        waiting: false,
        detail: "Working",
      },
      {
        id: "w3",
        label: "claude / w3",
        working: false,
        waiting: true,
        detail: "Needs you",
      },
    ]);
  });

  it("includes Relay-owned subagents for Relay and Custom Assistant chats", () => {
    const relay = {
      id: "r1",
      kind: "relay",
      conversationId: "conv-relay",
      workerLabels: { rw1: "Triage" },
    } as unknown as OrchestrationChat;
    const runs = [
      {
        record: { id: "rw1", agent: "claude", status: "finished" },
        relay: { conversationId: "conv-relay", targetId: "t1" },
      },
      {
        record: { id: "other", agent: "claude", status: "running" },
        relay: { conversationId: "conv-other", targetId: "t2" },
      },
    ] as unknown as DesktopRun[];

    expect(subagentsForChat(relay, runs, [relay])).toEqual([
      {
        id: "rw1",
        label: "Triage",
        working: false,
        waiting: false,
        detail: "Finished",
      },
    ]);
    expect(subagentsForChat(undefined, runs, [relay])).toEqual([]);
  });
});

describe("SidecarSubagents", () => {
  it("renders an empty message when the agent has no subagents", () => {
    expect(renderToStaticMarkup(<SidecarSubagents items={[]} onOpen={vi.fn()} />)).toContain(
      "No subagents yet.",
    );
  });

  it("renders subagent rows with spotlight for working subagents and opens the modal on click", () => {
    const onOpen = vi.fn();
    const items = [
      {
        id: "w1",
        label: "Export writer",
        handle: { name: "calm-fox", animal: "fox" as const, color: "blue" as const },
        working: true,
        waiting: false,
        detail: "Working",
      },
      {
        id: "w2",
        label: "Reviewer",
        working: false,
        waiting: false,
        detail: "Finished",
      },
    ];
    const html = renderToStaticMarkup(<SidecarSubagents items={items} onOpen={onOpen} />);
    expect(html).toContain('aria-label="Subagents"');
    expect(html).toContain('data-spotlight="own">Export writer<');
    expect(html).not.toContain('data-spotlight="own">Reviewer<');
    expect(html).toContain(">Working<");
    expect(html).toContain(">Finished<");

    const tree = SidecarSubagents({ items, onOpen });
    const buttons = elements(tree).filter((el) => typeof el.props.onClick === "function");
    expect(buttons).toHaveLength(2);
    const [firstButton] = buttons;
    if (!firstButton) throw new Error("Missing subagent button");
    (firstButton.props.onClick as () => void)();
    expect(onOpen).toHaveBeenCalledWith("w1", "Export writer");
  });
});
