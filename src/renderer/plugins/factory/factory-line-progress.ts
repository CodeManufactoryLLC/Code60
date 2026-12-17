/**
 * The progress strip under each spec on the Factory line, as data: one segment per step of the
 * spec's stage. Each stage's model function turns what the line has read into a `LineProgress`;
 * `FactoryLineStrip` draws it.
 */

/**
 * A segment's state. `working`: an agent, the reviewer, GitHub or a timer is at work on the step
 * (the only state that moves). `waiting`: the step waits for a person. `held`: the step waits for
 * the machine's other work, such as another spec's build, and no person can move it. `empty`: not
 * reached yet. `outdated`: done once, but what it was done for has since changed.
 */
export type SegmentState =
  | "done"
  | "working"
  | "waiting"
  | "held"
  | "failed"
  | "empty"
  | "outdated";

/** One step of a spec's stage. */
export interface LineSegment {
  key: string;
  name: string;
  state: SegmentState;
  /** How far a timed step has run, from 0 to 1; absent, the segment is filled whole. */
  fill?: number;
}

/** A spec's progress through its stage, and the words that go with it. */
export interface LineProgress {
  segments: LineSegment[];
  /** Short text to the right of the strip. */
  caption?: string;
  /** A tag beside the strip. */
  badge?: string;
  /** The strip's accessible label: the stage, the step reached and the total, in words. */
  label: string;
}
