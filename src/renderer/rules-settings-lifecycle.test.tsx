import type { EffectCallback, ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RulesSettings } from "./rules-settings.js";

const hooks = vi.hoisted(() => ({
  effects: [] as EffectCallback[],
  states: [] as unknown[],
  index: 0,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => {
    hooks.effects.push(effect);
  },
  useState: (initial: unknown) => {
    const slot = hooks.index++;
    if (!(slot in hooks.states)) hooks.states[slot] = initial;
    const setter = (next: unknown) => {
      hooks.states[slot] =
        typeof next === "function"
          ? (next as (previous: unknown) => unknown)(hooks.states[slot])
          : next;
    };
    return [hooks.states[slot], setter];
  },
  useId: () => "rules-id",
}));

// State slots, in the order the component declares them.
const SAVED = 0;
const DRAFT = 1;
const SAVING = 2;
const ERROR = 3;
const ATTEMPT = 4;

type Props = Parameters<typeof RulesSettings>[0];
type Node = ReactElement<Record<string, unknown>>;

/** One render pass: the section's header, text field and error notice, and its effect. */
function render(props: Props) {
  hooks.index = 0;
  hooks.effects = [];
  const section = RulesSettings(props) as Node;
  const [header, card] = section.props.children as [Node, Node];
  const [row, notice] = card.props.children as [Node, Node | null | false];
  const [, field] = row.props.children as [Node, Node];
  return {
    save: header.props.primaryAction as { disabled: boolean; reason?: string; run(): void },
    field: field.props as { value: string; disabled: boolean; onChange(event: unknown): void },
    notice: notice
      ? (notice.props as { message: string; action?: { label: string; onClick(): void } })
      : undefined,
    effect: hooks.effects[0] as EffectCallback,
  };
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

/** A backend whose calls settle when the test says so. */
function backend() {
  const read = deferred<{ rules: string }>();
  const save = deferred<void>();
  const api = {
    readGlobalRules: vi.fn(() => read.promise),
    saveGlobalRules: vi.fn((_rules: string) => save.promise),
  };
  return { api, read, save };
}

/** Lets the handlers attached to an already settled promise run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  hooks.states = [];
});

describe("Rules settings lifecycle", () => {
  it("reads the rules the first time the page is shown, then enables the field", async () => {
    const { api, read } = backend();
    render({ api, active: false }).effect();
    expect(api.readGlobalRules).not.toHaveBeenCalled();

    const first = render({ api, active: true });
    expect(first.field.disabled).toBe(true);
    first.effect();
    read.resolve({ rules: "Be brief." });
    await settle();
    expect(hooks.states[SAVED]).toBe("Be brief.");

    const loaded = render({ api, active: true });
    expect(loaded.field).toMatchObject({ value: "Be brief.", disabled: false });
    expect(loaded.save).toMatchObject({ disabled: true, reason: "No changes to save." });
    // Loaded rules are not read again.
    loaded.effect();
    expect(api.readGlobalRules).toHaveBeenCalledTimes(1);
  });

  it("ignores a read that finishes after the page is gone", async () => {
    const { api, read } = backend();
    const cleanup = render({ api, active: true }).effect();
    (cleanup as () => void)();
    read.resolve({ rules: "Be brief." });
    await settle();
    expect(hooks.states[SAVED]).toBeNull();

    const late = backend();
    const stop = render({ api: late.api, active: true }).effect();
    (stop as () => void)();
    late.read.reject(new Error("offline"));
    await settle();
    expect(hooks.states[ERROR]).toBeNull();
  });

  it("reports a failed read and reads again on Try again", async () => {
    const { api, read } = backend();
    render({ api, active: true }).effect();
    read.reject(new Error("offline"));
    await settle();

    const failed = render({ api, active: true });
    expect(failed.notice?.message).toBe("Could not load rules.");
    expect(failed.field.disabled).toBe(true);
    expect(failed.notice?.action?.label).toBe("Try again");
    failed.notice?.action?.onClick();
    expect(hooks.states[ATTEMPT]).toBe(1);
  });

  it("saves the trimmed draft and holds the field while saving", async () => {
    const { api, save } = backend();
    hooks.states = ["Be brief.", "Be brief.", false, null, 0];
    render({ api, active: true }).field.onChange({ target: { value: " Use metric units.\n" } });
    expect(hooks.states[DRAFT]).toBe(" Use metric units.\n");

    const edited = render({ api, active: true });
    expect(edited.save.disabled).toBe(false);
    edited.save.run();
    expect(api.saveGlobalRules).toHaveBeenCalledWith("Use metric units.");
    expect(hooks.states[SAVING]).toBe(true);
    expect(render({ api, active: true }).field.disabled).toBe(true);

    save.resolve();
    await settle();
    expect(hooks.states.slice(0, 4)).toEqual([
      "Use metric units.",
      " Use metric units.\n",
      false,
      null,
    ]);
    const saved = render({ api, active: true });
    expect(saved.save).toMatchObject({ disabled: true, reason: "No changes to save." });
    // An unchanged draft does not save again.
    saved.save.run();
    expect(api.saveGlobalRules).toHaveBeenCalledTimes(1);
  });

  it("reports a failed save, keeps the draft and offers no reload", async () => {
    const { api, save } = backend();
    hooks.states = ["", "Be brief.", false, null, 0];
    render({ api, active: true }).save.run();
    save.reject(new Error("read-only"));
    await settle();

    const failed = render({ api, active: true });
    expect(failed.notice).toEqual({
      message: "Could not save rules. Try again.",
      action: undefined,
    });
    expect(failed.field).toMatchObject({ value: "Be brief.", disabled: false });
    expect(failed.save.disabled).toBe(false);
  });

  it("does nothing before the backend is connected", () => {
    hooks.states = ["", "Be brief.", false, null, 0];
    const page = render({ active: true });
    page.effect();
    page.save.run();
    expect(hooks.states[SAVING]).toBe(false);
  });
});
