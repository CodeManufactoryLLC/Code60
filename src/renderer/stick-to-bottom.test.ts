import { describe, expect, it, vi } from "vitest";
import { createStickToBottom } from "./stick-to-bottom.js";

function setup(pinned = true) {
  let top = 0;
  const element = {
    scrollHeight: 1000,
    clientHeight: 400,
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      top = Math.round(Math.max(0, Math.min(this.scrollHeight - this.clientHeight, value)));
    },
  };
  const position = { pinned, top: 0 };
  const changed = vi.fn();
  const controller = createStickToBottom(element, position, changed);
  return { element, position, changed, controller };
}

describe("stick to bottom", () => {
  it("snaps to the newest content in one write while pinned", () => {
    const { element, position, controller, changed } = setup();
    controller.restore();
    expect(element.scrollTop).toBe(600);
    element.scrollHeight = 1800;
    controller.update();
    expect(element.scrollTop).toBe(1400);
    // The scroll event caused by our own write is not a reader's request.
    controller.onScroll();
    expect(position).toEqual({ pinned: true, top: 1400 });
    expect(changed).not.toHaveBeenCalled();
  });

  it("stops following when the reader scrolls up and never moves them while content streams", () => {
    const { element, position, controller, changed } = setup();
    controller.restore();
    element.scrollTop = 300;
    controller.onScroll();
    expect(position).toEqual({ pinned: false, top: 300 });
    expect(changed).toHaveBeenLastCalledWith(false);
    element.scrollHeight = 5000;
    controller.update();
    expect(element.scrollTop).toBe(300);
  });

  it("resumes when the reader returns to the bottom or asks for the latest", () => {
    const { element, position, controller, changed } = setup();
    controller.restore();
    element.scrollTop = 100;
    controller.onScroll();
    element.scrollTop = 599;
    controller.onScroll();
    expect(position.pinned).toBe(true);
    expect(changed).toHaveBeenLastCalledWith(true);
    controller.unpin();
    expect(position).toEqual({ pinned: false, top: 599 });
    element.scrollHeight = 2000;
    controller.pin();
    expect(element.scrollTop).toBe(1600);
    expect(position.pinned).toBe(true);
  });

  it("stays pinned when collapsing content clamps the offset", () => {
    const { element, position, controller } = setup();
    controller.restore();
    element.scrollHeight = 700;
    element.scrollTop = 600;
    controller.onScroll();
    expect(position).toEqual({ pinned: true, top: 300 });
  });

  it("restores a saved reading position after the view was hidden", () => {
    const { element, position, controller, changed } = setup(false);
    position.top = 250;
    controller.restore();
    expect(element.scrollTop).toBe(250);
    controller.update();
    expect(element.scrollTop).toBe(250);
    expect(changed).not.toHaveBeenCalled();
  });
});
