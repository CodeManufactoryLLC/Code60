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
    expect(html).toContain('aria-label="Spec steps: 4 of 4 approved"');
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
  });

  it("shows the Draft count beside New spec and passes each stage its light", () => {
    const groups: LineGroup[] = TRAJECTORY.map(({ id, name }) => ({
      stage: id,
      name,
      rows:
        id === "ready"
          ? [row("r", { stage: "ready", steps: approved })]
          : id === "design"
            ? [row("d", { stage: "design" })]
            : [],
    }));
    const html = renderToStaticMarkup(
      <FactoryLineFlow groups={groups} onOpenSpec={noop} onNew={noop} />,
    );
    expect(html).toContain('<span class="factory-line-draft-count">1 of 2 approved</span>');
  });
});
