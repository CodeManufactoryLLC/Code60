import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette, TOOLTIP_DELAY_MS, Tooltips } from "./overlays.js";

const hooks = vi.hoisted(() => ({
  effects: [] as EffectCallback[],
  states: [] as unknown[],
  setters: [] as ReturnType<typeof vi.fn>[],
  index: 0,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => {
    hooks.effects.push(effect);
  },
  useLayoutEffect: () => {},
  useState: (initial: unknown) => {
    const slot = hooks.index++;
    const value =
      slot in hooks.states
        ? hooks.states[slot]
        : typeof initial === "function"
          ? (initial as () => unknown)()
          : initial;
    const setter = vi.fn((next: unknown) => {
      hooks.states[slot] =
        typeof next === "function"
          ? (next as (prev: unknown) => unknown)(hooks.states[slot])
          : next;
    });
    hooks.setters[slot] = setter;
    return [value, setter];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useId: () => "tooltip-id",
}));

class FakeElement extends EventTarget {
  dataset: Record<string, string | undefined>;
  private attrs = new Map<string, string>();
  isConnected = true;
  parentElement: FakeElement | null = null;
  scrollLeft = 0;
  scrollTop = 0;
  ownerDocument: { scrollingElement: null };

  constructor(
    attrs: Record<string, string>,
    dataset: Record<string, string | undefined> = {},
    ownerDocument: { scrollingElement: null },
  ) {
    super();
    this.dataset = dataset;
    this.ownerDocument = ownerDocument;
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
  }
  closest() {
    return this;
  }
  matches() {
    return false;
  }
  contains(node: unknown) {
    return node === this;
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
}

describe("Tooltips timing and data-tooltip precedence (UX-4.2.3, UX-4.2.5)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    hooks.effects = [];
    hooks.states = [];
    hooks.setters = [];
    hooks.index = 0;
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("Node", FakeElement);
    const doc = Object.assign(new EventTarget(), {
      activeElement: null,
      scrollingElement: null,
    });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", new EventTarget());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses a 400 ms hover delay, prefers data-tooltip over aria-label, and does not bypass delay on consecutive hovers", () => {
    expect(TOOLTIP_DELAY_MS).toBe(400);

    Tooltips();
    const cleanups = hooks.effects.map((effect) => effect());
    const doc = document as unknown as EventTarget & { scrollingElement: null };

    const first = new FakeElement(
      { "aria-label": "More actions for Claude" },
      { tooltip: "Actions" },
      doc,
    );
    const overFirst = Object.assign(new Event("pointerover"), { buttons: 0 });
    Object.defineProperty(overFirst, "target", { value: first });
    doc.dispatchEvent(overFirst);

    vi.advanceTimersByTime(399);
    expect(hooks.states[0]).toBeUndefined();

    vi.advanceTimersByTime(1);
    expect(hooks.states[0]).toEqual({ text: "Actions", keys: undefined, target: first });
    expect(first.getAttribute("aria-describedby")).toBe("tooltip-id");

    // Hide tooltip and immediately hover a second button: must still wait full 400 ms.
    const outFirst = Object.assign(new Event("pointerout"), { relatedTarget: null });
    doc.dispatchEvent(outFirst);
    expect(hooks.states[0]).toBeUndefined();

    const second = new FakeElement({ "aria-label": "Back" }, {}, doc);
    const overSecond = Object.assign(new Event("pointerover"), { buttons: 0 });
    Object.defineProperty(overSecond, "target", { value: second });
    doc.dispatchEvent(overSecond);

    vi.advanceTimersByTime(399);
    expect(hooks.states[0]).toBeUndefined();

    vi.advanceTimersByTime(1);
    expect(hooks.states[0]).toEqual({ text: "Back", keys: undefined, target: second });

    for (const cleanup of cleanups.reverse()) if (typeof cleanup === "function") cleanup();
  });

  it("shows no tooltip for a close button named only by its aria-label", () => {
    Tooltips();
    const cleanups = hooks.effects.map((effect) => effect());
    const doc = document as unknown as EventTarget & { scrollingElement: null };

    const close = new FakeElement({ "aria-label": "Close current tab" }, {}, doc);
    const over = Object.assign(new Event("pointerover"), { buttons: 0 });
    Object.defineProperty(over, "target", { value: close });
    doc.dispatchEvent(over);

    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(hooks.states[0]).toBeUndefined();

    for (const cleanup of cleanups.reverse()) if (typeof cleanup === "function") cleanup();
  });
});

describe("CommandPalette tooltip deduplication (UX-4.2.4)", () => {
  it("omits redundant title attribute on disabled commands whose reason is already rendered inline", () => {
    const html = renderToStaticMarkup(
      <CommandPalette
        commands={[
          {
            id: "sessions",
            label: "Sessions",
            group: "Pages",
            disabled: true,
            reason: "Connect to a database first",
            run: () => {},
          },
        ]}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Connect to a database first");
    expect(html).not.toContain('title="Connect to a database first"');
  });
});
