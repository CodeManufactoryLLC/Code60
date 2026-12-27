import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adoptStillSheet,
  HISTORY_SHADOW_CSS,
  HISTORY_SHADOW_ELEMENTS,
  resetHistoryShadowSheetForTests,
  stillHistoryShadowRoots,
} from "./history-shadow-styles.js";

class FakeSheet {
  text = "";
  replaceSync(text: string) {
    this.text = text;
  }
}

interface Controller {
  hostConnected?(): void;
  hostUpdated?(): void;
}

class FakeHost {
  renderRoot = { adoptedStyleSheets: ["upstream"] as unknown[] };
  controllers: Controller[] = [];
  addController(controller: Controller) {
    this.controllers.push(controller);
  }
  connect() {
    for (const controller of this.controllers) controller.hostConnected?.();
  }
  update() {
    for (const controller of this.controllers) controller.hostUpdated?.();
  }
}

/** A Lit-like element class: its initializers run on each instance it makes. */
function elementClass() {
  const initializers: ((host: FakeHost) => void)[] = [];
  const defined = function litLikeElement() {} as unknown as CustomElementConstructor & {
    addInitializer(initializer: (host: FakeHost) => void): void;
    create(): FakeHost;
  };
  defined.addInitializer = (initializer) => {
    initializers.push(initializer);
  };
  defined.create = () => {
    const host = new FakeHost();
    for (const initializer of initializers) initializer(host);
    return host;
  };
  return defined;
}

function registry(defined: Map<string, CustomElementConstructor>) {
  const waiting = new Map<string, (value: CustomElementConstructor) => void>();
  return {
    get: (name: string) => defined.get(name),
    whenDefined: (name: string) =>
      new Promise<CustomElementConstructor>((resolve) => waiting.set(name, resolve)),
    define(name: string, value: CustomElementConstructor) {
      defined.set(name, value);
      waiting.get(name)?.(value);
    },
  };
}

const sheet = () => new FakeSheet() as unknown as CSSStyleSheet;
const sheets = (host: FakeHost) => host.renderRoot.adoptedStyleSheets;
const ours = (host: FakeHost) =>
  sheets(host).filter((entry) => (entry as FakeSheet).text === HISTORY_SHADOW_CSS);

describe("history shadow styles", () => {
  beforeEach(() => resetHistoryShadowSheetForTests());

  it("makes one sheet, however often it is called, and shares it across classes", () => {
    const make = vi.fn(sheet);
    const first = elementClass();
    const second = elementClass();
    const fakes = registry(
      new Map([
        ["cds-aichat-history-panel-item", first],
        ["cds-overflow-menu", second],
      ]),
    );
    stillHistoryShadowRoots(fakes, make, () => {});
    stillHistoryShadowRoots(fakes, make, () => {});
    expect(make).toHaveBeenCalledTimes(1);
    const one = first.create();
    const two = second.create();
    one.connect();
    two.connect();
    expect(ours(one)[0]).toBe(ours(two)[0]);
  });

  it("sweeps a class's elements already in the page once it is defined", async () => {
    const fakes = registry(new Map());
    const upgraded = Object.assign(new FakeHost(), {
      matches: (selector: string) => selector === "cds-search",
      shadowRoot: undefined,
    });
    const page = { querySelectorAll: () => [upgraded] };
    stillHistoryShadowRoots(
      fakes,
      sheet,
      () => {},
      page as unknown as Parameters<typeof stillHistoryShadowRoots>[3],
    );
    // Not listed under the full selector, so the first sweep leaves it for its definition.
    expect(upgraded.controllers).toHaveLength(0);
    fakes.define("cds-search", elementClass());
    await expect.poll(() => upgraded.controllers.length).toBe(1);
  });
  it("turns transitions off, leaves animations, and fills a keyboard-focused menu item", () => {
    expect(HISTORY_SHADOW_CSS).toContain("*, *::before, *::after { transition: none !important; }");
    expect(HISTORY_SHADOW_CSS).not.toMatch(/animation/);
    expect(HISTORY_SHADOW_CSS).toMatch(
      /cds-overflow-menu-item:not\(\[danger\], \[disabled\]\)\) \.cds--overflow-menu-options__btn:focus-visible \{ background-color: var\(--cds-layer-hover\); \}/,
    );
    expect(HISTORY_SHADOW_CSS).toContain(
      ":host(cds-search) .cds--search-input { border-block-end: 1px solid var(--cds-border-strong-02); }",
    );
    // Keyboard focus shows the app's thin inset line inside the shadow roots too.
    expect(HISTORY_SHADOW_CSS).toContain(
      ":focus-visible { outline: 1px solid var(--code60-focus, currentColor) !important; outline-offset: -1px !important; }",
    );
    // It replaces Carbon's band; on a filled button it sits inside the fill, in the label's color.
    expect(HISTORY_SHADOW_CSS).toContain(
      ".cds--btn:focus-visible { box-shadow: none !important; }",
    );
    expect(HISTORY_SHADOW_CSS).toContain(
      ":host(:not(cds-overflow-menu)) :is(.cds--btn--primary, .cds--btn--secondary, .cds--btn--danger):focus-visible { outline-color: var(--code60-focus-on-fill, currentColor) !important; outline-offset: -3px !important; }",
    );
  });

  it("covers the history row, its panel overlay and the controls inside it", () => {
    for (const name of [
      "cds-aichat-history-panel-item",
      "cds-aichat-history-panel",
      "cds-aichat-history-panel-menu",
      "cds-overflow-menu",
      "cds-icon-button",
    ]) {
      expect(HISTORY_SHADOW_ELEMENTS).toContain(name);
    }
  });

  it("adds the sheet when a row connects and keeps it through updates", () => {
    const row = elementClass();
    const fakes = registry(new Map([["cds-aichat-history-panel-item", row]]));
    const queued: (() => void)[] = [];
    expect(stillHistoryShadowRoots(fakes, sheet, (task) => queued.push(task))).toBe(1);
    const host = row.create();
    host.connect();
    expect(sheets(host)[0]).toBe("upstream");
    expect(ours(host)).toHaveLength(1);
    // A component that replaces its sheets while connecting gets the rule back right after.
    host.renderRoot.adoptedStyleSheets = ["replaced"];
    for (const task of queued) task();
    expect(ours(host)).toHaveLength(1);
    host.renderRoot.adoptedStyleSheets = ["replaced again"];
    host.update();
    host.update();
    expect(sheets(host)).toHaveLength(2);
    expect(ours(host)).toHaveLength(1);
  });

  it("controls each instance once, however often it is set up", () => {
    const row = elementClass();
    const fakes = registry(new Map([["cds-overflow-menu", row]]));
    stillHistoryShadowRoots(fakes, sheet, () => {});
    // A second history mounting changes nothing more.
    expect(stillHistoryShadowRoots(fakes, sheet, () => {})).toBe(1);
    const host = row.create();
    expect(host.controllers).toHaveLength(1);
  });

  it("changes elements defined later, once they are defined", async () => {
    const fakes = registry(new Map());
    expect(stillHistoryShadowRoots(fakes, sheet, () => {})).toBe(0);
    const search = elementClass();
    fakes.define("cds-search", search);
    await expect.poll(() => search.create().controllers.length).toBe(1);
  });

  it("skips elements that are not Lit elements", () => {
    const plain = class {} as unknown as CustomElementConstructor;
    expect(
      stillHistoryShadowRoots(registry(new Map([["cds-button", plain]])), sheet, () => {}),
    ).toBe(0);
  });

  it("does nothing without a custom element registry or constructable sheets", () => {
    expect(stillHistoryShadowRoots(undefined, sheet)).toBe(0);
    expect(stillHistoryShadowRoots(registry(new Map()), undefined)).toBe(0);
  });

  it("controls elements already connected, in the document and inside open shadow roots", () => {
    const outer = Object.assign(new FakeHost(), {
      matches: (selector: string) => selector.split(", ").includes("cds-aichat-history-panel-item"),
      shadowRoot: undefined as unknown,
    });
    const inner = Object.assign(new FakeHost(), {
      matches: (selector: string) => selector.split(", ").includes("cds-overflow-menu"),
      shadowRoot: undefined,
    });
    const unrelated = { matches: () => false, shadowRoot: undefined };
    const listed = { matches: () => true, shadowRoot: undefined };
    outer.shadowRoot = { querySelectorAll: () => [inner, unrelated] };
    const document = { querySelectorAll: () => [outer, listed] };
    stillHistoryShadowRoots(
      registry(new Map()),
      sheet,
      () => {},
      document as unknown as Parameters<typeof stillHistoryShadowRoots>[3],
    );
    for (const host of [outer, inner]) {
      expect(host.controllers).toHaveLength(1);
      host.connect();
      expect(ours(host)).toHaveLength(1);
    }
  });

  it("leaves a host without a shadow root alone", () => {
    const host = { addController() {} };
    expect(() => adoptStillSheet(host, sheet())).not.toThrow();
  });
});
