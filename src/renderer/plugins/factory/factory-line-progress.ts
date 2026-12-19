/**
 * A spec's progress through its stage on the Factory line, as data: one segment per condition the
 * spec must meet before it may leave the stage. The pie on the card's play button draws one wedge
 * per segment, and only once every segment is done does the pie become play (the rule: a card's
 * progress is complete before it may advance). Time, attempts, rounds and the next pull are not
 * conditions; they go in the caption. Each stage's model function turns what the line has read
 * into a `LineProgress`; `FactoryLinePlay` draws it.
 */

/**
 * A segment's state. `working`: an agent, the reviewer, GitHub or a timer is at work on the
 * condition (the only state that moves). `waiting`: the condition waits for a person. `held`: it
 * waits for the machine's other work, such as another spec's build, and no person can move it.
 * `empty`: not met yet. `outdated`: met once, but what it was met for has since changed.
 */
export type SegmentState =
  | "done"
  | "working"
  | "waiting"
  | "held"
  | "failed"
  | "empty"
  | "outdated";

/** One condition of a spec's stage. */
export interface LineSegment {
  key: string;
  name: string;
  state: SegmentState;
  /** How far a timed condition has run, from 0 to 1; absent, the wedge is filled whole. */
  fill?: number;
}

/** A spec's conditions for leaving its stage, and the words that go with them. */
export interface LineProgress {
  segments: LineSegment[];
  /** Reason shown on the blocked symbol beside the donut. */
  blocked?: string;
  /** Short text under the spec's title: time, attempts, rounds, the next pull. */
  caption?: string;
  /** A tag beside the caption. */
  badge?: string;
  /** The pie's accessible label: the stage and how many conditions are met, in words. */
  label: string;
  /** The caption counts time, so the card is drawn again each second. */
  ticks?: boolean;
  /** The caption warns: a build past most of its time. */
  warn?: boolean;
}

/** Whether every condition is met: the pie is full and the card may advance. */
export const progressFull = (progress: LineProgress | undefined): boolean =>
  !!progress &&
  progress.segments.length > 0 &&
  progress.segments.every((segment) => segment.state === "done");

/** How many conditions are met. */
export const progressDone = (progress: LineProgress): number =>
  progress.segments.filter((segment) => segment.state === "done").length;

/** The pie's label: the stage, then how many of its conditions are met. */
export const conditionsLabel = (stage: string, segments: readonly LineSegment[]): string =>
  `${stage}: ${segments.filter((segment) => segment.state === "done").length} of ${segments.length} done`;
