import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LineGroup, LineRow } from "./factory-line.js";
import { progressWorking, stageActive } from "./factory-line-active.js";
import type { LineProgress } from "./factory-line-progress.js";
import { FactoryLineStrip, fillWidth, segmentTitle } from "./factory-line-strip.js";
import { FactoryLineStage } from "./factory-line-view.js";

const building: LineProgress = {
  label: "Building: step 2 of 4, Implement",
  caption: "2 of 4",
  badge: "Retry 1",
  segments: [
    { key: "plan", name: "Plan", state: "done" },
    { key: "implement", name: "Implement", state: "working" },
    { key: "approve", name: "Approve", state: "waiting" },
    { key: "verify", name: "Verify", state: "empty" },
  ],
};

function render(progress: LineProgress): string {
  return renderToStaticMarkup(<FactoryLineStrip progress={progress} />);
}

describe("FactoryLineStrip", () => {
  it("labels the strip as a progress bar with the given words and its done count", () => {
    const html = render(building);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-label="Building: step 2 of 4, Implement"');
    expect(html).toContain('aria-valuemin="0"');
    expect(html).toContain('aria-valuemax="4"');
    expect(html).toContain('aria-valuenow="1"');
  });

  it("gives each segment its state and its name and state words on hover", () => {
    const html = render(building);
    expect(html).toContain('data-state="done" title="Plan: Done"');
    expect(html).toContain('data-state="working" title="Implement: In progress"');
    expect(html).toContain('data-state="waiting" title="Approve: Waiting for a person"');
    expect(html).toContain('data-state="empty" title="Verify: Not started"');
  });

  it("says failed and out of date in words", () => {
    expect(segmentTitle({ name: "Checks", state: "failed" })).toBe("Checks: Failed");
    expect(segmentTitle({ name: "Review", state: "outdated" })).toBe("Review: Out of date");
    const html = render({
      label: "In review",
      segments: [{ key: "review", name: "Review", state: "outdated" }],
    });
    expect(html).toContain('data-state="outdated"');
  });

  it("says a segment held for a build waits for a build, not a person", () => {
    expect(segmentTitle({ name: "Next pull", state: "held" })).toBe(
      "Next pull: Waiting for a build",
    );
  });

  it("shows its caption and badge, and neither when absent", () => {
    const html = render(building);
    expect(html).toContain('<span class="factory-line-caption">2 of 4</span>');
    expect(html).toContain("factory-line-badge");
    expect(html).toContain("Retry 1");
    const bare = render({ label: "Ready", segments: [] });
    expect(bare).not.toContain("factory-line-caption");
    expect(bare).not.toContain("factory-line-badge");
  });

  it("fills a timed segment to its share, kept between 0% and 100%", () => {
    const html = render({
      label: "Queued: next pull in 2 minutes",
      segments: [{ key: "wait", name: "Next pull", state: "working", fill: 0.25 }],
    });
    expect(html).toContain("data-timed");
    expect(html).toContain('class="factory-line-segment-fill" style="inline-size:25%"');
    expect(render(building)).not.toContain("factory-line-segment-fill");
    expect(fillWidth(-1)).toBe("0%");
    expect(fillWidth(2)).toBe("100%");
    expect(fillWidth(Number.NaN)).toBe("0%");
    expect(fillWidth(1 / 3)).toBe("33.3%");
  });
});

describe("stage activity light", () => {
  const row = (specId: string) => ({ specId }) as LineRow;
  const group: LineGroup = {
    stage: "factory-building",
    name: "Building",
    rows: [row("a"), row("b")],
  };
  const idle: LineProgress = {
    label: "Building",
    segments: [
      { key: "x", name: "X", state: "waiting" },
      { key: "y", name: "Y", state: "held" },
    ],
  };

  it("is on only while a spec of the stage has a working segment", () => {
    expect(progressWorking(undefined)).toBe(false);
    expect(progressWorking(idle)).toBe(false);
    expect(progressWorking(building)).toBe(true);
    expect(stageActive(group, () => undefined)).toBe(false);
    expect(stageActive(group, () => idle)).toBe(false);
    expect(stageActive(group, (r) => (r.specId === "b" ? building : idle))).toBe(true);
    expect(stageActive({ rows: [] }, () => building)).toBe(false);
  });

  it("marks the stage's number active and hides nothing else", () => {
    const empty: LineGroup = { stage: "factory-building", name: "Building", rows: [] };
    const on = renderToStaticMarkup(
      <FactoryLineStage group={empty} onOpenSpec={() => undefined} active />,
    );
    expect(on).toContain('class="factory-line-number" data-active=""');
    const off = renderToStaticMarkup(
      <FactoryLineStage group={empty} onOpenSpec={() => undefined} />,
    );
    expect(off).not.toContain("data-active");
  });
});
