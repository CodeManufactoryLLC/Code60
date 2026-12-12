import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApplicationClient, DesktopRun, Snapshot } from "../bridge/index.js";
import { RelayChanges } from "./relay-changes.js";
import type { ShownSnapshot } from "./shown-view.js";

const worker = (id: string, exploratory: boolean): DesktopRun =>
  ({
    record: { id, agent: "fake", status: "idle", startedAt: "2026-12-08T00:00:00.000Z" },
    relay: {
      conversationId: "relay",
      generation: 1,
      taskId: "task",
      targetId: "target",
      cwd: "/work/a",
      workspaceMode: "worktree",
      reviewId: `review-${id}`,
      ...(exploratory ? { exploratory: true as const } : {}),
    },
  }) as unknown as DesktopRun;

describe("Relay changes by target", () => {
  it("marks only an exploratory worker's review as never merged automatically", () => {
    const snapshot = {
      chat: { kind: "relay", conversationId: "relay", generation: 1, reviewRevision: 0 },
      runs: [worker("trial", true), worker("keeper", false)],
    } as unknown as ShownSnapshot;
    const html = renderToStaticMarkup(
      <RelayChanges api={{} as ApplicationClient} snapshot={snapshot} active={false} />,
    );
    const label = ", exploratory (never merged automatically)";
    expect(html.split(label)).toHaveLength(2);
    expect(html.indexOf(label)).toBeGreaterThan(html.indexOf("fake changes"));
  });
});
