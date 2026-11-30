import { describe, expect, it, vi } from "vitest";
import { completeCommandOnKey, type PickerKeyEvent } from "./command-picker.js";

/** Minimal stand-ins for the shadow DOM nodes the handler walks. */
class FakeOption {
  clicked = 0;
  constructor(
    readonly hovered = false,
    readonly disabled = false,
  ) {}
  matches(selector: string) {
    return selector === ":hover" && this.hovered;
  }
  click() {
    this.clicked++;
  }
}
class FakeRoot {
  nodeType = 11;
  constructor(readonly children: unknown[] = []) {}
  querySelectorAll(selector: string) {
    if (selector === "*") return this.children;
    return this.children.filter(
      (child) => child instanceof FakeOption && !child.disabled && selector.includes("option"),
    );
  }
}
class FakeList {
  localName = "cds-custom-aichat-autocomplete";
  isConnected = true;
  shadowRoot: FakeRoot;
  constructor(
    readonly options: FakeOption[],
    readonly items = [{ id: "review" }],
    private readonly navigated = false,
  ) {
    this.shadowRoot = new FakeRoot(options);
  }
  hasNavigated() {
    return this.navigated;
  }
}
class FakeHost {
  localName = "div";
  constructor(readonly shadowRoot: FakeRoot | null) {}
}

function keydown(
  path: unknown[],
  overrides: Partial<PickerKeyEvent> = {},
): PickerKeyEvent & { prevented: boolean; stopped: boolean } {
  const event = {
    key: "Enter",
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    currentTarget: undefined as unknown,
    prevented: false,
    stopped: false,
    composedPath: () => path,
    preventDefault: vi.fn(() => {
      event.prevented = true;
    }),
    stopImmediatePropagation: vi.fn(() => {
      event.stopped = true;
    }),
    ...overrides,
  };
  return event;
}

const ids = new Set(["review"]);
const editor = (text = "/rev") => ({ textContent: text });

describe("command picker keys", () => {
  it("completes the first command on Enter and Tab instead of sending", () => {
    for (const key of ["Enter", "Tab"]) {
      const first = new FakeOption();
      const second = new FakeOption();
      const list = new FakeList([first, second]);
      const event = keydown([editor(), new FakeRoot([list])], { key });
      completeCommandOnKey(ids)(event);
      expect(first.clicked).toBe(1);
      expect(second.clicked).toBe(0);
      expect(event.prevented && event.stopped).toBe(true);
    }
  });

  it("completes the hovered command and skips disabled ones", () => {
    const disabled = new FakeOption(false, true);
    const plain = new FakeOption();
    const hovered = new FakeOption(true);
    const list = new FakeList([disabled, plain, hovered]);
    completeCommandOnKey(ids)(keydown([editor("$re"), new FakeRoot([list])]));
    expect(hovered.clicked).toBe(1);
    expect(plain.clicked + disabled.clicked).toBe(0);
  });

  it("finds a list nested in shadow roots below the chat container", () => {
    const option = new FakeOption();
    const list = new FakeList([option]);
    const container = new FakeRoot([new FakeHost(new FakeRoot([new FakeHost(null), list]))]);
    const event = keydown([editor()], { currentTarget: container });
    completeCommandOnKey(ids)(event);
    expect(option.clicked).toBe(1);
  });

  it("leaves Carbon's own handling alone when it should", () => {
    const cases: [string, PickerKeyEvent, FakeOption][] = [];
    const add = (name: string, build: (option: FakeOption) => PickerKeyEvent) => {
      const option = new FakeOption();
      cases.push([name, build(option), option]);
    };
    add("other key", (o) => keydown([editor(), new FakeRoot([new FakeList([o])])], { key: "a" }));
    add("shift+Enter", (o) =>
      keydown([editor(), new FakeRoot([new FakeList([o])])], { shiftKey: true }),
    );
    add("IME composing", (o) =>
      keydown([editor(), new FakeRoot([new FakeList([o])])], { isComposing: true }),
    );
    add("no trigger text", (o) => keydown([editor("plain"), new FakeRoot([new FakeList([o])])]));
    add("arrow-key selection", (o) =>
      keydown([editor(), new FakeRoot([new FakeList([o], [{ id: "review" }], true)])]),
    );
    add("another suggestion list", (o) =>
      keydown([editor(), new FakeRoot([new FakeList([o], [{ id: "starter" }])])]),
    );
    add("no list", () => keydown([editor(), new FakeRoot([])], { currentTarget: {} }));
    for (const [name, event, option] of cases) {
      completeCommandOnKey(ids)(event);
      expect(option.clicked, name).toBe(0);
      expect(event.preventDefault, name).not.toHaveBeenCalled();
    }
  });

  it("does nothing when the open list has no selectable command", () => {
    const list = new FakeList([new FakeOption(false, true)]);
    const event = keydown([editor(), new FakeRoot([list])]);
    completeCommandOnKey(ids)(event);
    expect(event.prevented).toBe(false);
  });
});
