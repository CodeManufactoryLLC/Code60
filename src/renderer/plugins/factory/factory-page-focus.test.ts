import { describe, expect, it, vi } from "vitest";
import { focusLineRow, lineFocusStep } from "./factory-page.js";

/** A line row as the page finds it: its spec ID, and its title button. */
function row(specId: string) {
  const title = { focus: vi.fn() };
  return {
    title,
    element: {
      dataset: { specId },
      scrollIntoView: vi.fn(),
      querySelector: vi.fn((selector: string) =>
        selector === ".factory-line-open" ? title : null,
      ),
    },
  };
}

describe("a workflow's link to its spec's row on the line (REQ-3.2)", () => {
  it("brings the spec's row into view and focuses its title", () => {
    const other = row("spec-1");
    const wanted = row("spec-2");
    const root = { querySelectorAll: vi.fn(() => [other.element, wanted.element]) };
    expect(focusLineRow(root as unknown as ParentNode, "spec-2")).toBe(true);
    expect(root.querySelectorAll).toHaveBeenCalledWith("[data-spec-id]");
    expect(wanted.element.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(wanted.title.focus).toHaveBeenCalledOnce();
    expect(other.element.scrollIntoView).not.toHaveBeenCalled();
  });

  it("answers false while the line does not show the spec yet", () => {
    const root = { querySelectorAll: vi.fn(() => [row("spec-1").element]) };
    expect(focusLineRow(root as unknown as ParentNode, "spec-2")).toBe(false);
  });

  it("closes the stream dialog once per request, and stops looking once the row was found", () => {
    const focus = { specId: "spec-2", at: 1 };
    expect(lineFocusStep(undefined, {})).toEqual({ close: false, look: false });
    expect(lineFocusStep(focus, {})).toEqual({ close: true, look: true });
    // A row the line does not show is looked for again without closing a dialog opened since.
    expect(lineFocusStep(focus, { closed: focus })).toEqual({ close: false, look: true });
    expect(lineFocusStep(focus, { closed: focus, found: focus })).toEqual({
      close: false,
      look: false,
    });
    // The same spec asked for again is a new request.
    expect(lineFocusStep({ ...focus, at: 2 }, { closed: focus, found: focus })).toEqual({
      close: true,
      look: true,
    });
  });
});
