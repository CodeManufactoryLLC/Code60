import { describe, expect, it } from "vitest";
import {
  type ActivityNode,
  INHERITED_ACTIVITY_TEXT,
  shownActivity,
  worksInside,
} from "./inherited-activity.js";

const leaf = (own: boolean): ActivityNode => ({ own });
const container = (
  open: boolean,
  children: readonly ActivityNode[],
  change: Partial<ActivityNode> = {},
): ActivityNode => ({ own: false, open, children, ...change });

describe("inherited activity", () => {
  it("shows on a closed container while something nested at any depth works", () => {
    expect(shownActivity(container(false, [leaf(false), leaf(true)]))).toBe("inherited");
    const deep = container(false, [container(true, [container(false, [leaf(true)])])]);
    expect(shownActivity(deep)).toBe("inherited");
  });

  it("shows nothing on an open container", () => {
    expect(shownActivity(container(true, [leaf(true)]))).toBeUndefined();
  });

  it("puts it on a closed nested container, not on the open one around it", () => {
    const inner = container(false, [leaf(true)]);
    const outer = container(true, [inner]);
    expect(shownActivity(outer)).toBeUndefined();
    expect(shownActivity(inner)).toBe("inherited");
  });

  it("shows own activity open or closed, and before anything inherited", () => {
    expect(shownActivity(leaf(true))).toBe("own");
    expect(shownActivity(leaf(false))).toBeUndefined();
    expect(shownActivity(container(true, [leaf(true)], { own: true }))).toBe("own");
    expect(shownActivity(container(false, [leaf(true)], { own: true }))).toBe("own");
  });

  it("starts when the container is closed and stops when it is opened", () => {
    const children = [leaf(true)];
    expect(shownActivity(container(true, children))).toBeUndefined();
    expect(shownActivity(container(false, children))).toBe("inherited");
    expect(shownActivity(container(true, children))).toBeUndefined();
    // Opened: the working element shows it itself.
    expect(shownActivity(children[0] as ActivityNode)).toBe("own");
  });

  it("stops on a closed container when its last working element stops", () => {
    expect(shownActivity(container(false, [leaf(true), leaf(true)]))).toBe("inherited");
    expect(shownActivity(container(false, [leaf(false), leaf(true)]))).toBe("inherited");
    expect(shownActivity(container(false, [leaf(false), leaf(false)]))).toBeUndefined();
  });

  it("leaves out what a closed container still draws, which shows its own", () => {
    const kept = [leaf(true)];
    expect(shownActivity(container(false, [], { kept }))).toBeUndefined();
    expect(shownActivity(container(false, [leaf(true)], { kept }))).toBe("inherited");
    // A kept container that is itself closed over working elements shows it, not the outer one.
    const keptClosed = container(false, [leaf(true)]);
    expect(shownActivity(container(false, [], { kept: [keptClosed] }))).toBeUndefined();
    expect(shownActivity(keptClosed)).toBe("inherited");
  });

  it("counts work hidden outside the listed children, such as agents a row waits on", () => {
    expect(shownActivity(container(false, [], { hidden: true }))).toBe("inherited");
    expect(shownActivity(container(true, [], { hidden: true }))).toBeUndefined();
    expect(shownActivity({ own: false, hidden: true })).toBeUndefined();
  });

  it("finds work in a node or anything nested in it", () => {
    expect(worksInside(leaf(true))).toBe(true);
    expect(worksInside(container(true, [container(false, [], { kept: [leaf(true)] })]))).toBe(true);
    expect(worksInside(container(false, [leaf(false)]))).toBe(false);
    expect(worksInside(container(true, [], { hidden: true }))).toBe(true);
  });

  it("says in words that something inside works", () => {
    expect(INHERITED_ACTIVITY_TEXT).toBe("An agent inside is working");
  });
});
