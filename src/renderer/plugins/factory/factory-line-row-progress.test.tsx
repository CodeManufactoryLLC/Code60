import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FactorySettings, SpecSteps } from "../../../bridge/index.js";
import { TRAJECTORY } from "../spec-trajectory.js";
import type { LineGroup, LineRow } from "./factory-line.js";
import { FactoryLineFlow, FactoryLineStage } from "./factory-line-view.js";

const approved: SpecSteps = {
  intent: { status: "approved" },
  requirements: { status: "approved" },
  design: { status: "approved" },
  plan: { status: "approved" },
};
const settings = { maxAttempts: 3, maxMinutes: 100, everyMinutes: 15 } as FactorySettings;

function row(specId: string, extra: Partial<LineRow>): LineRow {
  return {
    projectId: "p1",
    project: "One",
    specId,
    title: `Spec ${specId}`,
    updatedAt: "2026-12-16T00:00:00.000Z",
    task: { id: specId, position: 0, status: "spec" } as LineRow["task"],
    ...extra,
  };
}

const noop = () => undefined;

describe("progress strips on the line", () => {
  it("draws a row's strip with the line's context, and none without it", () => {
    const group: LineGroup = {
      stage: "ready",
      name: "Ready",
      rows: [row("a", { stage: "ready", steps: approved })],
    };
    const html = renderToStaticMarkup(
      <FactoryLineStage group={group} onOpenSpec={noop} progress={{}} />,
    );
    expect(html).toContain('aria-label="Ready: 4 of 4 steps approved"');
    expect(html).toContain('data-stage="ready"');
    const bare = renderToStaticMarkup(<FactoryLineStage group={group} onOpenSpec={noop} />);
    expect(bare).not.toContain("factory-line-row-progress");
  });

  it("marks a building row's time line amber past 80 percent and lights the stage", () => {
    const startedAt = new Date(Date.now() - 90 * 60_000).toISOString();
    const group: LineGroup = {
      stage: "factory-building",
      name: "Building",
      rows: [row("b", { stage: "factory-building", item: { startedAt } as never, settings })],
    };
    const html = renderToStaticMarkup(
      <FactoryLineStage group={group} onOpenSpec={noop} progress={{}} active />,
    );
    expect(html).toContain("data-warn");
    expect(html).toContain("Attempt 1 of 3");
    expect(html).toContain("data-time-line");
  });

  it("keeps a stalled building row's strip at full height, without the thin time line", () => {
    const startedAt = new Date(Date.now() - 90 * 60_000).toISOString();
    const group: LineGroup = {
      stage: "factory-building",
      name: "Building",
      rows: [
        row("b", {
          stage: "factory-building",
          stalled: true,
          item: { startedAt } as never,
          settings,
        }),
      ],
    };
    const html = renderToStaticMarkup(
      <FactoryLineStage group={group} onOpenSpec={noop} progress={{}} active />,
    );
    expect(html).toContain("factory-line-row-progress");
    expect(html).not.toContain("data-time-line");
  });

  it("shows the Draft count, without Ready's specs, beside the Intent card's name", () => {
    const groups: LineGroup[] = TRAJECTORY.map(({ id, name }) => ({
      stage: id,
      name,
      rows:
        id === "ready"
          ? [row("r", { stage: "ready", steps: approved })]
          : id === "design"
            ? [row("d", { stage: "design" })]
            : id === "plan"
              ? [row("p", { stage: "plan", steps: approved })]
              : [],
    }));
    const html = renderToStaticMarkup(
      <FactoryLineFlow groups={groups} onOpenSpec={noop} onNew={noop} />,
    );
    const count = '<span class="factory-line-draft-count">1 of 2 approved</span>';
    expect(html.split("factory-line-draft-count")).toHaveLength(2);
    // In Intent's heading, right after the stage's own count.
    const heading = html.slice(html.indexOf("<h2>"), html.indexOf("</h2>"));
    expect(heading).toContain("Intent");
    expect(heading).toMatch(new RegExp(`factory-line-count"[^>]*>[^<]*</span> ${count}$`));
  });
});
