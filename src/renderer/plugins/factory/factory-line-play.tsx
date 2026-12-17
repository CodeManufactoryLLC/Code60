import { Tag } from "@carbon/react";
import { useId } from "react";
import { Icon } from "../../kit.js";
import type { AdvanceOffer } from "../spec-trajectory.js";
import {
  type LineProgress,
  type LineSegment,
  progressDone,
  progressFull,
  type SegmentState,
} from "./factory-line-progress.js";

/** What each state says in a condition's hover text. */
const SEGMENT_STATE_WORDS: Record<SegmentState, string> = {
  done: "Done",
  working: "In progress",
  waiting: "Waiting for a person",
  held: "Waiting for other work",
  failed: "Failed",
  empty: "Not yet",
  outdated: "Out of date",
};

/** A condition's hover text: its name and its state in words. */
export function segmentTitle({ name, state }: Pick<LineSegment, "name" | "state">): string {
  return `${name}: ${SEGMENT_STATE_WORDS[state]}`;
}

/** The play button's size, in pixels: the pie has the same circumference. */
const PLAY_SIZE = 32;
/** The pie's radius in the button's own units: the play icon's circle, 7 of 16. */
const RADIUS = 14;
const CENTER = PLAY_SIZE / 2;
/** More wedges than this draw without gaps, as one even fill. */
const GAPS_UP_TO = 12;
/** The gap between two wedges, in degrees. */
const GAP = 6;

/** A point on the pie's edge, `degrees` clockwise from the top. */
function edge(degrees: number): string {
  const radians = ((degrees - 90) * Math.PI) / 180;
  const x = CENTER + RADIUS * Math.cos(radians);
  const y = CENTER + RADIUS * Math.sin(radians);
  return `${Math.round(x * 1000) / 1000} ${Math.round(y * 1000) / 1000}`;
}

/** The path of one wedge, from `start` to `end` degrees clockwise from the top. */
export function wedgePath(start: number, end: number): string {
  const sweep = Math.min(end - start, 359.999);
  const large = sweep > 180 ? 1 : 0;
  return `M ${CENTER} ${CENTER} L ${edge(start)} A ${RADIUS} ${RADIUS} 0 ${large} 1 ${edge(start + sweep)} Z`;
}

/**
 * The wedges of a pie: one per condition, clockwise from the top, a small gap between each while
 * there are few. A timed condition draws its whole wedge as not yet met, then the part that has
 * run in its state's colour.
 */
export function pieWedges(
  segments: readonly LineSegment[],
): { key: string; state: SegmentState; d: string; timed?: true }[] {
  const count = segments.length;
  if (count === 0) return [];
  const gap = count > 1 && count <= GAPS_UP_TO ? GAP : 0;
  const share = 360 / count;
  return segments.flatMap((segment, index) => {
    const start = index * share + gap / 2;
    const end = (index + 1) * share - gap / 2;
    if (segment.fill === undefined || segment.state !== "working")
      return [{ key: segment.key, state: segment.state, d: wedgePath(start, end) }];
    const fill = Number.isFinite(segment.fill) ? Math.min(1, Math.max(0, segment.fill)) : 0;
    const wedges: { key: string; state: SegmentState; d: string; timed?: true }[] = [
      { key: `${segment.key}-rest`, state: "empty", d: wedgePath(start, end) },
    ];
    if (fill > 0)
      wedges.push({
        key: segment.key,
        state: "working",
        d: wedgePath(start, start + (end - start) * fill),
        timed: true,
      });
    return wedges;
  });
}

/** The pie: one wedge per condition, coloured by its state. Decoration: its button names it. */
function Pie({ progress }: { progress: LineProgress }) {
  // An id fit for a url() reference: React's ids carry characters a paint reference may reject.
  const hatch = `factory-line-hatch-${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg
      className="factory-line-pie"
      viewBox={`0 0 ${PLAY_SIZE} ${PLAY_SIZE}`}
      width={PLAY_SIZE}
      height={PLAY_SIZE}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        {/* Held for the machine's other work: not a person's turn, so hatched, not amber. */}
        <pattern id={hatch} width="4" height="4" patternUnits="userSpaceOnUse">
          <rect width="4" height="4" className="factory-line-hatch-ground" />
          <path d="M-1,1 l2,-2 M0,4 l4,-4 M3,5 l2,-2" className="factory-line-hatch-line" />
        </pattern>
      </defs>
      {pieWedges(progress.segments).map((wedge) => (
        <path
          key={wedge.key}
          className="factory-line-wedge"
          data-state={wedge.state}
          data-timed={wedge.timed ? "" : undefined}
          d={wedge.d}
          fill={wedge.state === "held" ? `url(#${hatch})` : undefined}
        />
      ))}
    </svg>
  );
}

/** Whether an action does a stage's own work (write a step, continue a stopped spec). */
const workAction = (offer: AdvanceOffer | undefined): "write" | "continue" | undefined =>
  offer?.action?.kind === "write" || offer?.action?.kind === "continue"
    ? offer.action.kind
    : undefined;

/**
 * Whether play may advance the spec: it has an advance and, unless that advance is the stage's
 * own work, every condition of the stage is met.
 */
export function playAllowed(
  advance: AdvanceOffer | undefined,
  progress: LineProgress | undefined,
): boolean {
  if (!advance?.action) return false;
  return !!workAction(advance) || progressFull(progress);
}

/** The hover text: what play does (or why it is off), then each condition in words. */
export function playTitle(
  advance: AdvanceOffer | undefined,
  progress: LineProgress | undefined,
): string {
  const full = progressFull(progress);
  const head = advance?.action && !full && !workAction(advance) ? "" : (advance?.label ?? "");
  const conditions = full ? [] : (progress?.segments.map(segmentTitle) ?? []);
  return [head, ...conditions].filter(Boolean).join("\n");
}

/**
 * A spec's play button, at its card's upper right. While the spec has conditions left to meet, it
 * is a pie of them: one wedge per condition, filling as each is met. Once every one is met it
 * becomes play, the same circle, and play advances the spec (the rule: a card's progress is
 * complete before it may advance). Work the stage needs from a person (writing a step, continuing
 * a stopped spec) sits in the middle of the pie and may be pressed at any time. Without
 * conditions (Done, or not read yet) it is play as before, off unless it may advance.
 */
export function FactoryLinePlay({
  progress,
  advance,
  title,
  disabled = false,
  unchecked = false,
  onPlay,
}: {
  progress: LineProgress | undefined;
  advance: AdvanceOffer | undefined;
  /** The spec's title, for the button's name. */
  title: string;
  disabled?: boolean;
  /** No conditions are read at all: play advances whenever the spec can, as before the pie. */
  unchecked?: boolean;
  onPlay?: (() => void) | undefined;
}) {
  const full = progressFull(progress);
  const work = workAction(advance);
  const pie = progress && !full && progress.segments.length > 0;
  const allowed =
    (unchecked ? !!advance?.action : playAllowed(advance, progress)) && !disabled && !!onPlay;
  const hover = unchecked ? (advance?.label ?? "") : playTitle(advance, progress);
  const state = pie ? `${progressDone(progress)} of ${progress.segments.length} done` : undefined;
  // Work is named by its action alone, as before the pie, so the name stays put while the pie
  // fills; the conditions left are the button's description.
  const name = work
    ? `${advance?.label}: ${title}`
    : allowed
      ? `${advance?.label}: ${title}`
      : pie
        ? `${progress.label}: ${title}`
        : `${advance?.label ?? "Play"}: ${title}`;
  const face = pie ? (
    <>
      <Pie progress={progress} />
      {work && (
        <span className="factory-line-play-work">
          <Icon name={work === "write" ? "edit" : "renew"} width="12" height="12" />
        </span>
      )}
    </>
  ) : (
    <Icon name="play--filled" width={PLAY_SIZE} height={PLAY_SIZE} />
  );
  // A pie with nothing a person can do now is a picture, not a control.
  if (pie && !work)
    return (
      <span
        className="factory-line-play"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={progress.segments.length}
        aria-valuenow={progressDone(progress)}
        aria-valuetext={state}
        aria-label={name}
        title={hover}
        data-pie=""
      >
        {face}
      </span>
    );
  return (
    <button
      type="button"
      className="factory-line-play"
      aria-label={name}
      aria-description={work && pie ? progress.label : undefined}
      title={hover}
      data-pie={pie ? "" : undefined}
      data-full={!pie ? "" : undefined}
      disabled={!(work ? !disabled && !!onPlay : allowed)}
      onClick={onPlay}
    >
      {face}
    </button>
  );
}

/** The words under a spec's title: time, attempts, rounds or the next pull, and a badge. */
export function FactoryLineCaption({ progress }: { progress: LineProgress }) {
  const { caption, badge, warn } = progress;
  if (!caption && !badge) return null;
  return (
    <div className="factory-line-progress" data-warn={warn ? "" : undefined}>
      {caption && <span className="factory-line-caption">{caption}</span>}
      {badge && (
        <Tag size="sm" type="warm-gray" className="factory-line-badge">
          {badge}
        </Tag>
      )}
    </div>
  );
}
