import { Tag } from "@carbon/react";
import { useId } from "react";
import { Icon, type IconName } from "../../kit.js";
import type { AdvanceOffer, TrajectoryStage } from "../spec-trajectory.js";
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

/** The play button's size, in pixels: the donut has the same circumference. */
const PLAY_SIZE = 32;
const CENTER = PLAY_SIZE / 2;
/** The donut's outer radius in the button's own units. */
const OUTER = 15;
/** The donut's inner radius: the hole holds the stage's icon. */
const INNER = 10.5;
/** More segments than this draw without gaps, as one even ring. */
const GAPS_UP_TO = 12;
/**
 * The gap between two segments, in the button's units. It is as wide at the inner edge as at the
 * outer, so a gap reads as a clean cut rather than a thin wedge pointing at the middle.
 */
const GAP = 1.5;

/** The angle, in degrees, that half a gap takes at `radius`: wider near the middle. */
const halfGap = (radius: number): number => (Math.asin(GAP / 2 / radius) * 180) / Math.PI;

/** A point at `radius` from the middle, `degrees` clockwise from the top. */
function point(radius: number, degrees: number): string {
  const radians = ((degrees - 90) * Math.PI) / 180;
  const x = CENTER + radius * Math.cos(radians);
  const y = CENTER + radius * Math.sin(radians);
  return `${Math.round(x * 1000) / 1000} ${Math.round(y * 1000) / 1000}`;
}

/** A whole ring, drawn as two half circles each way so the hole stays open. */
const WHOLE_RING =
  `M ${point(OUTER, 0)} A ${OUTER} ${OUTER} 0 1 1 ${point(OUTER, 180)} ` +
  `A ${OUTER} ${OUTER} 0 1 1 ${point(OUTER, 360)} Z ` +
  `M ${point(INNER, 0)} A ${INNER} ${INNER} 0 1 0 ${point(INNER, 180)} ` +
  `A ${INNER} ${INNER} 0 1 0 ${point(INNER, 360)} Z`;

/**
 * The path of one segment of the ring, from `start` to `end` degrees clockwise from the top, cut
 * back by half a gap at each end that has one. Empty when the gaps leave nothing to draw.
 */
export function ringPath(
  start: number,
  end: number,
  gaps: { start: boolean; end: boolean } = { start: false, end: false },
): string {
  if (!gaps.start && !gaps.end && end - start >= 360) return WHOLE_RING;
  const cut = (radius: number) => [
    start + (gaps.start ? halfGap(radius) : 0),
    end - (gaps.end ? halfGap(radius) : 0),
  ];
  const [outerStart = start, outerEnd = end] = cut(OUTER);
  const [innerStart = start, rawInnerEnd = end] = cut(INNER);
  if (outerEnd <= outerStart) return "";
  const innerEnd = Math.max(innerStart, rawInnerEnd);
  const large = (sweep: number) => (sweep > 180 ? 1 : 0);
  return (
    `M ${point(OUTER, outerStart)} ` +
    `A ${OUTER} ${OUTER} 0 ${large(outerEnd - outerStart)} 1 ${point(OUTER, outerEnd)} ` +
    `L ${point(INNER, innerEnd)} ` +
    `A ${INNER} ${INNER} 0 ${large(innerEnd - innerStart)} 0 ${point(INNER, innerStart)} Z`
  );
}

/** One drawn segment of the donut. */
export interface DonutSegment {
  key: string;
  state: SegmentState;
  d: string;
  timed?: true;
}

/**
 * The segments of a donut: one per condition, clockwise from the top, a gap of even width between
 * each while there are few. A timed condition draws its whole segment as not yet met, then the
 * part that has run in its state's colour.
 */
export function donutSegments(segments: readonly LineSegment[]): DonutSegment[] {
  const count = segments.length;
  if (count === 0) return [];
  const gapped = count > 1 && count <= GAPS_UP_TO;
  const gaps = { start: gapped, end: gapped };
  const share = 360 / count;
  return segments.flatMap((segment, index): DonutSegment[] => {
    const start = index * share;
    const end = (index + 1) * share;
    if (segment.fill === undefined || segment.state !== "working")
      return [{ key: segment.key, state: segment.state, d: ringPath(start, end, gaps) }];
    const fill = Number.isFinite(segment.fill) ? Math.min(1, Math.max(0, segment.fill)) : 0;
    const drawn: DonutSegment[] = [
      { key: `${segment.key}-rest`, state: "empty", d: ringPath(start, end, gaps) },
    ];
    const run = ringPath(start, start + (end - start) * fill, {
      start: gapped,
      end: fill >= 1 && gapped,
    });
    if (fill > 0 && run) drawn.push({ key: segment.key, state: "working", d: run, timed: true });
    return drawn;
  });
}

/** The icon in the middle of each stage's donut: one of its own for every stage. */
export const STAGE_ICONS = {
  intent: "idea",
  requirements: "list--checked",
  design: "pen--fountain",
  plan: "roadmap",
  ready: "flag",
  "factory-queued": "hourglass",
  "factory-building": "tools",
  "factory-review": "view",
  "factory-deploying": "rocket",
  done: "checkmark--outline",
} as const satisfies Record<TrajectoryStage, IconName>;

/** The donut: one segment per condition, coloured by its state. Decoration: its button names it. */
function Donut({ progress }: { progress: LineProgress }) {
  // An id fit for a url() reference: React's ids carry characters a paint reference may reject.
  const hatch = `factory-line-hatch-${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg
      className="factory-line-donut"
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
      {donutSegments(progress.segments)
        .filter((segment) => segment.d)
        .map((segment) => (
          <path
            key={segment.key}
            className="factory-line-wedge"
            data-state={segment.state}
            data-timed={segment.timed ? "" : undefined}
            d={segment.d}
            fill={segment.state === "held" ? `url(#${hatch})` : undefined}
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
 * is a donut of them: one segment per condition, filling as each is met. Once every one is met it
 * becomes play, the same circle, and play advances the spec (the rule: a card's progress is
 * complete before it may advance). Work the stage needs from a person (writing a step, continuing
 * a stopped spec) sits on the donut as a badge, the stage's icon in its middle, and may be pressed at any
 * time. Without conditions (Done, or not read yet) it is play as before, off unless it may advance.
 */
export function FactoryLinePlay({
  progress,
  advance,
  stage,
  title,
  disabled = false,
  unchecked = false,
  onPlay,
}: {
  progress: LineProgress | undefined;
  advance: AdvanceOffer | undefined;
  /** The stage the spec is in: its icon sits in the donut's middle. */
  stage?: TrajectoryStage | undefined;
  /** The spec's title, for the button's name. */
  title: string;
  disabled?: boolean;
  /** No conditions are read at all: play advances whenever the spec can, as before the donut. */
  unchecked?: boolean;
  onPlay?: (() => void) | undefined;
}) {
  const full = progressFull(progress);
  const work = workAction(advance);
  const donut = progress && !full && progress.segments.length > 0;
  const allowed =
    (unchecked ? !!advance?.action : playAllowed(advance, progress)) && !disabled && !!onPlay;
  const hover = unchecked ? (advance?.label ?? "") : playTitle(advance, progress);
  const state = donut ? `${progressDone(progress)} of ${progress.segments.length} done` : undefined;
  // Work is named by its action alone, as before the donut, so the name stays put while the donut
  // fills; the conditions left are the button's description.
  const name = work
    ? `${advance?.label}: ${title}`
    : allowed
      ? `${advance?.label}: ${title}`
      : donut
        ? `${progress.label}: ${title}`
        : `${advance?.label ?? "Play"}: ${title}`;
  const face = donut ? (
    <>
      <Donut progress={progress} />
      {stage && (
        <span className="factory-line-stage-icon">
          <Icon name={STAGE_ICONS[stage]} width="14" height="14" />
        </span>
      )}
      {work && (
        <span className="factory-line-play-work">
          <Icon name={work === "write" ? "edit" : "renew"} width="10" height="10" />
        </span>
      )}
    </>
  ) : (
    <Icon name="play--filled" width={PLAY_SIZE} height={PLAY_SIZE} />
  );
  // A donut with nothing a person can do now is a picture, not a control.
  if (donut && !work)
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
        data-donut=""
      >
        {face}
      </span>
    );
  return (
    <button
      type="button"
      className="factory-line-play"
      aria-label={name}
      aria-description={work && donut ? progress.label : undefined}
      title={hover}
      data-donut={donut ? "" : undefined}
      data-full={!donut ? "" : undefined}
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
