import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AdvanceOffer } from "../spec-trajectory.js";
import {
  FactoryLineCaption,
  FactoryLinePlay,
  pieWedges,
  playAllowed,
  playTitle,
  segmentTitle,
  wedgePath,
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

describe("pieWedges", () => {
  it("draws one wedge per condition clockwise from the top, with gaps while few", () => {
    const wedges = pieWedges(progress("done", "working", "empty").segments);
    expect(wedges.map((wedge) => wedge.state)).toEqual(["done", "working", "empty"]);
    // The first wedge starts just past the top, after half a gap.
    expect(wedges[0]?.d).toBe(wedgePath(3, 117));
  });

  it("draws many conditions without gaps, as one even fill", () => {
    const many = progress(...Array.from({ length: 13 }, () => "done" as const));
    const share = 360 / 13;
    expect(pieWedges(many.segments)[1]?.d).toBe(wedgePath(share, share * 2));
  });

  it("draws a timed condition whole as not met, then the part that has run", () => {
    const wedges = pieWedges([segment("quiet", "working", { fill: 0.5 })]);
    expect(wedges.map((wedge) => [wedge.state, wedge.timed])).toEqual([
      ["empty", undefined],
      ["working", true],
    ]);
    expect(pieWedges([segment("quiet", "working", { fill: 0 })])).toHaveLength(1);
    expect(pieWedges([])).toEqual([]);
  });

  it("draws a whole circle for one condition without losing the arc", () => {
    expect(wedgePath(0, 360)).toMatch(/A 14 14 0 1 1/);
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

  it("is a pie, not a button, while conditions remain and nothing is for a person to do", () => {
    const html = draw({ progress: progress("done", "working"), advance: off, title: "T", onPlay });
    expect(html).toMatch(/^<span class="factory-line-play" role="progressbar"/);
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain('aria-label="Stage: conditions: T"');
    expect(html.match(/class="factory-line-wedge"/g)).toHaveLength(2);
    expect(html).not.toContain("<button");
  });

  it("keeps play off behind the pie until it is full", () => {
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

  it("puts a step to write or a stopped spec to continue in the pie's middle, pressable", () => {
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
          badge: "Question waiting",
          warn: true,
        }}
      />,
    );
    expect(html).toContain("data-warn");
    expect(html).toContain(">Attempt 1 of 3<");
    expect(html).toContain("Question waiting");
    expect(renderToStaticMarkup(<FactoryLineCaption progress={progress("done")} />)).toBe("");
  });
});
