import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AdvanceOffer } from "../spec-trajectory.js";
import {
  donutSegments,
  FactoryLineCaption,
  FactoryLinePlay,
  playAllowed,
  playTitle,
  ringPath,
  STAGE_ICONS,
  segmentTitle,
} from "./factory-line-play.js";
import type { LineProgress, LineSegment, SegmentState } from "./factory-line-progress.js";

const segment = (key: string, state: SegmentState, extra: Partial<LineSegment> = {}) => ({
  key,
  name: key,
  state,
  ...extra,
});
const progress = (...states: SegmentState[]): LineProgress => ({
  segments: states.map((state, index) => segment(`c${index + 1}`, state)),
  label: "Stage: conditions",
});

const approve: AdvanceOffer = { action: { kind: "approve" }, label: "Approve spec" };
const write: AdvanceOffer = {
  action: { kind: "write", step: "design" },
  label: "Write design",
};
const resume: AdvanceOffer = { action: { kind: "continue" }, label: "Continue" };
const off: AdvanceOffer = { label: "The Factory is building it" };

describe("donutSegments", () => {
  it("draws one segment per condition clockwise from the top, with gaps while few", () => {
    const drawn = donutSegments(progress("done", "working", "empty").segments);
    expect(drawn.map((segment) => segment.state)).toEqual(["done", "working", "empty"]);
    expect(drawn[0]?.d).toBe(ringPath(0, 120, { start: true, end: true }));
  });

  it("cuts gaps of even width, not wedges: a gap takes a wider angle nearer the middle", () => {
    const d = ringPath(0, 120, { start: true, end: true });
    const [outer, inner] = [...d.matchAll(/A ([\d.]+) [\d.]+ 0 \d [01] ([\d.]+) ([\d.]+)/g)];
    // The outer arc starts its end later than the inner arc ends (clockwise), by the extra angle
    // the same gap width takes at the smaller radius.
    const angle = (x: string | undefined, y: string | undefined) =>
      (Math.atan2(Number(y) - 16, Number(x) - 16) * 180) / Math.PI + 90;
    expect(angle(outer?.[2], outer?.[3])).toBeGreaterThan(angle(inner?.[2], inner?.[3]) + 2);
    expect(outer?.[1]).toBe("15");
    expect(inner?.[1]).toBe("10.5");
  });

  it("draws many conditions without gaps, as one even ring", () => {
    const many = progress(...Array.from({ length: 13 }, () => "done" as const));
    const share = 360 / 13;
    expect(donutSegments(many.segments)[1]?.d).toBe(ringPath(share, share * 2));
  });

  it("draws a timed condition whole as not met, then the part that has run", () => {
    const drawn = donutSegments([segment("quiet", "working", { fill: 0.5 })]);
    expect(drawn.map((segment) => [segment.state, segment.timed])).toEqual([
      ["empty", undefined],
      ["working", true],
    ]);
    expect(donutSegments([segment("quiet", "working", { fill: 0 })])).toHaveLength(1);
    expect(donutSegments([])).toEqual([]);
  });

  it("skips a run too short to show past its gap", () => {
    const drawn = donutSegments([
      segment("quiet", "working", { fill: 0.001 }),
      segment("other", "empty"),
    ]);
    expect(drawn.map((segment) => segment.key)).toEqual(["quiet-rest", "other"]);
  });

  it("draws a whole ring with its hole open for one condition", () => {
    const d = ringPath(0, 360);
    expect(d.match(/M /g)).toHaveLength(2);
    expect(d).toMatch(/A 15 15 0 1 1/);
    expect(d).toMatch(/A 10.5 10.5 0 1 0/);
  });
});

describe("playAllowed", () => {
  it("lets play advance only once every condition is met", () => {
    expect(playAllowed(approve, progress("done", "empty"))).toBe(false);
    expect(playAllowed(approve, progress("done", "done"))).toBe(true);
    expect(playAllowed(approve, undefined)).toBe(false);
    expect(playAllowed(off, progress("done"))).toBe(false);
  });

  it("lets a person do the stage's own work at any time", () => {
    expect(playAllowed(write, progress("done", "empty"))).toBe(true);
    expect(playAllowed(resume, progress("failed"))).toBe(true);
  });
});

describe("playTitle", () => {
  it("lists the conditions under what play does, or alone while play cannot advance", () => {
    expect(playTitle(write, progress("done", "empty"))).toBe("Write design\nc1: Done\nc2: Not yet");
    expect(playTitle(approve, progress("done", "held"))).toBe(
      "c1: Done\nc2: Waiting for other work",
    );
    expect(playTitle(approve, progress("done"))).toBe("Approve spec");
    expect(segmentTitle({ name: "Checks", state: "waiting" })).toBe("Checks: Waiting for a person");
  });
});

describe("FactoryLinePlay", () => {
  const draw = (props: Parameters<typeof FactoryLinePlay>[0]) =>
    renderToStaticMarkup(<FactoryLinePlay {...props} />);
  const onPlay = () => undefined;

  it("is a donut, not a button, while conditions remain and nothing is for a person to do", () => {
    const html = draw({ progress: progress("done", "working"), advance: off, title: "T", onPlay });
    expect(html).toMatch(/^<span class="factory-line-play" role="progressbar"/);
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain('aria-label="Stage: conditions: T"');
    expect(html.match(/class="factory-line-wedge"/g)).toHaveLength(2);
    expect(html).not.toContain("<button");
  });

  it("keeps play off behind the donut until it is full", () => {
    const html = draw({
      progress: progress("done", "empty"),
      advance: approve,
      title: "T",
      onPlay,
    });
    expect(html).not.toContain("<button");
    expect(html).not.toContain("play--filled");
  });

  it("becomes play, the same circle, once every condition is met", () => {
    const html = draw({ progress: progress("done", "done"), advance: approve, title: "T", onPlay });
    expect(html).toMatch(/^<button type="button" class="factory-line-play"/);
    expect(html).toContain('aria-label="Approve spec: T"');
    expect(html).toContain('width="32"');
    expect(html).toContain("data-full");
    expect(html).not.toContain("disabled");
    expect(html).not.toContain("factory-line-wedge");
  });

  it("turns play off while an earlier play is at work, or when the spec cannot advance", () => {
    const full = progress("done");
    expect(
      draw({ progress: full, advance: approve, title: "T", disabled: true, onPlay }),
    ).toContain('disabled=""');
    expect(draw({ progress: full, advance: off, title: "T", onPlay })).toContain('disabled=""');
    expect(draw({ progress: undefined, advance: approve, title: "T", onPlay })).toContain(
      'disabled=""',
    );
  });

  it("puts a step to write or a stopped spec to continue on the donut, pressable", () => {
    const writing = draw({
      progress: progress("done", "empty"),
      advance: write,
      title: "T",
      onPlay,
    });
    expect(writing).toMatch(/^<button/);
    expect(writing).toContain("factory-line-play-work");
    expect(writing).toContain('aria-label="Write design: T"');
    expect(writing).toContain('aria-description="Stage: conditions"');
    expect(writing).not.toContain("disabled");
    const stopped = draw({ progress: progress("failed"), advance: resume, title: "T", onPlay });
    expect(stopped).toContain("factory-line-play-work");
    expect(stopped).not.toContain("disabled");
  });

  it("puts the stage's own icon in the donut's middle, a different one for every stage", () => {
    const html = draw({
      progress: progress("done", "empty"),
      advance: off,
      stage: "factory-building",
      title: "T",
      onPlay,
    });
    expect(html).toContain('class="factory-line-stage-icon"');
    expect(html).toContain('class="factory-line-donut"');
    expect(new Set(Object.values(STAGE_ICONS)).size).toBe(Object.keys(STAGE_ICONS).length);
    expect(
      draw({ progress: progress("done", "empty"), advance: off, title: "T", onPlay }),
    ).not.toContain("factory-line-stage-icon");
  });

  it("hatches a held wedge with its own pattern", () => {
    const html = draw({ progress: progress("held"), advance: off, title: "T", onPlay });
    const id = html.match(/<pattern id="([\w-]+)"/)?.[1];
    expect(id).toMatch(/^factory-line-hatch-/);
    expect(html).toContain(`fill="url(#${id})"`);
  });

  it("plays as before when the line reads no conditions at all", () => {
    const html = draw({
      progress: undefined,
      advance: approve,
      title: "T",
      unchecked: true,
      onPlay,
    });
    expect(html).not.toContain("disabled");
    expect(html).toContain('title="Approve spec"');
  });
});

describe("FactoryLineCaption", () => {
  it("shows the caption and badge, marks a warning, and draws nothing without words", () => {
    const html = renderToStaticMarkup(
      <FactoryLineCaption
        progress={{
          ...progress("done"),
          caption: "Attempt 1 of 3",
          badge: "Waiting on its Work Owner",
          warn: true,
        }}
      />,
    );
    expect(html).toContain("data-warn");
    expect(html).toContain(">Attempt 1 of 3<");
    expect(html).toContain("Waiting on its Work Owner");
    expect(renderToStaticMarkup(<FactoryLineCaption progress={progress("done")} />)).toBe("");
  });
});
