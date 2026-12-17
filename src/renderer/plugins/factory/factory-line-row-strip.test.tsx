import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  FACTORY_DEFAULT_SETTINGS,
  type FactoryItem,
  type ProjectTask,
} from "../../../bridge/index.js";
import type { LineGroup, LineRow } from "./factory-line.js";
import { FactoryLineRowStrip } from "./factory-line-row-strip.js";
import { FactoryLineStage } from "./factory-line-view.js";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");

function row(specId: string, extra: Partial<LineRow>): LineRow {
  return {
    projectId: "p",
    project: "Project",
    specId,
    title: `Spec ${specId}`,
    updatedAt: "2026-12-16T11:15:00.000Z",
    task: {
      id: specId,
      status: "factory-review",
      updatedAt: "2026-12-16T11:15:00.000Z",
    } as ProjectTask,
    ...extra,
  };
}

const item = (fields: Partial<FactoryItem>) => fields as FactoryItem;

function stage(group: LineGroup): string {
  // The line passes what the strips read; with none, the stage draws no strips.
  return renderToStaticMarkup(
    <FactoryLineStage group={group} onOpenSpec={() => undefined} progress={{}} />,
  );
}

describe("FactoryLineStage progress strips", () => {
  it("draws each In review spec's rounds with its step in words", () => {
    const html = stage({
      stage: "factory-review",
      name: "In review",
      rows: [
        row("a", {
          stage: "factory-review",
          item: item({ stage: "repair", reviews: 1, repairing: true }),
          settings: reviewSettings(),
        }),
        row("b", {
          stage: "factory-review",
          item: item({ stage: "merge", reviews: 2, heldFor: "factory-deploying" }),
          settings: reviewSettings(),
        }),
      ],
    });
    expect(html).toContain('aria-label="In review: round 1 of 3, Repairing"');
    expect(html).toContain('aria-label="In review: round 2 of 3, Waiting for merge"');
    expect(html).toContain(">Waiting for merge<");
    expect(html.match(/role="progressbar"/g)).toHaveLength(2);
  });

  it("draws where a spec in Needs attention stopped, with the question badge", () => {
    const html = stage({
      stage: "factory-review",
      name: "In review",
      rows: [
        row("c", {
          stage: "factory-review",
          stalled: true,
          item: item({ stoppedAt: "repair", asked: true }),
        }),
      ],
    });
    expect(html).toContain('aria-label="Needs attention: stopped at Repair"');
    expect(html).toContain("Stopped ");
    expect(html).toContain("Question waiting");
  });

  it("draws Done's summary, and nothing new for a spec run by hand", () => {
    const done = stage({
      stage: "done",
      name: "Done",
      rows: [row("d", { stage: "done", item: item({ attempts: 2, reviews: 1 }) })],
    });
    expect(done).toContain(">2 attempts · 1 review<");
    const running = stage({
      stage: "factory-building",
      name: "Building",
      rows: [row("e", { stage: "factory-building", byHand: true })],
    });
    expect(running).not.toContain('role="progressbar"');
    expect(running).toContain("Run by hand");
  });
});

describe("FactoryLineRowStrip", () => {
  it("says how long ago a spec stopped at the given time", () => {
    const html = renderToStaticMarkup(
      <FactoryLineRowStrip row={row("f", { stalled: true })} now={NOW} />,
    );
    expect(html).toContain(">Stopped 45m ago<");
  });

  it("shows the fallback, such as Running's workflow bar, when the stage has no strip", () => {
    const html = renderToStaticMarkup(
      <FactoryLineRowStrip
        row={row("g", { stage: "factory-building", byHand: true })}
        fallback={<span>workflow bar</span>}
      />,
    );
    expect(html).toBe("<span>workflow bar</span>");
    expect(
      renderToStaticMarkup(<FactoryLineRowStrip row={row("h", { stage: "factory-queued" })} />),
    ).toBe("");
  });
});

function reviewSettings() {
  return { ...FACTORY_DEFAULT_SETTINGS, maxReviews: 3 };
}
