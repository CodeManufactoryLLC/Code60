import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import type { ProviderManagement } from "./provider-management.js";
import { moveAnnouncement, orderKeyTarget, PROVIDER_DRAG_TYPE } from "./provider-order.js";

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  effects: [] as (() => void)[],
}));
// Supporting tests for the row handlers: the page is called as a function and its handler props
// are invoked from the returned tree. The browser journey covers real focus and dragging.
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useState: (initial: unknown) => {
      const index = hooks.index++;
      if (!(index in hooks.slots)) hooks.slots[index] = initial;
      return [
        hooks.slots[index],
        (value: unknown) => {
          hooks.slots[index] = value;
        },
      ];
    },
    useRef: (initial: unknown) => {
      const index = hooks.index++;
      hooks.slots[index] ??= { current: initial };
      return hooks.slots[index];
    },
    useEffect: (effect: () => void) => hooks.effects.push(effect),
  };
});
vi.mock("./openrouter-key.js", () => ({ OpenRouterKeyRow: () => null }));
const { ProvidersPage } = await import("./providers-page.js");

beforeEach(() => {
  hooks.slots = [];
  hooks.index = 0;
});
const providers = ["claude", "codex", "droid"].map((id) => ({
  id,
  name: id[0]?.toUpperCase() + id.slice(1),
  logo: id,
  guidance: "",
}));
function page(blockedReason: string | null = null, primaryBlockedReason: string | null = null) {
  const snapshot = {
    agentSetup: {
      complete: true,
      primary: "claude",
      enabled: ["claude", "codex", "droid"],
      session: null,
      management: { blockedReason, primaryBlockedReason },
      providers,
    },
  } as unknown as Snapshot;
  const act = vi.fn(async () => {});
  const management = {
    pending: false,
    error: "",
    addReason: null,
    mode: null,
    provider: null,
    act,
    signIn: vi.fn(),
    clearDefault: vi.fn(async () => {}),
    setCodeMode: vi.fn(async () => {}),
    add: vi.fn(),
    closeSetup: vi.fn(),
  } as unknown as ProviderManagement;
  const api = {} as ApplicationClient;
  const render = () => {
    hooks.index = 0;
    hooks.effects = [];
    return ProvidersPage({ api, snapshot, management }) as ReactElement;
  };
  return { snapshot, management, api, act, render };
}
type Props = Record<string, unknown> & { children?: ReactNode };
function find(node: ReactNode, match: (props: Props) => boolean): Props[] {
  if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
  if (!isValidElement(node)) return [];
  const props = node.props as Props;
  return [...(match(props) ? [props] : []), ...find(props.children, match)];
}
const byLabel = (tree: ReactNode, label: string) => {
  const [found] = find(tree, (props) => props["aria-label"] === label);
  if (!found) throw new Error(`No ${label}`);
  return found;
};
const row = (tree: ReactNode, id: string) => {
  const [found] = find(tree, (props) => props["data-provider"] === id);
  if (!found) throw new Error(`No row ${id}`);
  return found;
};
const press = (props: Props) => (props.onClick as () => void)();
const status = (tree: ReactNode) =>
  find(tree, (props) => props.role === "status").map((props) => props.children)[0];

it("moves with the buttons, announces the new position and asks to keep focus on the row", () => {
  const { act, render } = page();
  press(byLabel(render(), "Move Codex up"));
  expect(act).toHaveBeenLastCalledWith({ type: "move", provider: "codex", index: 0 });
  expect(status(render())).toBe("Codex moved to position 1 of 3. Codex is now the primary.");
  press(byLabel(render(), "Move Codex down"));
  expect(act).toHaveBeenLastCalledWith({ type: "move", provider: "codex", index: 2 });
  expect(status(render())).toBe("Codex moved to position 3 of 3.");
  // The disabled ends send nothing even if pressed.
  press(byLabel(render(), "Move Claude up"));
  press(byLabel(render(), "Move Droid down"));
  expect(act).toHaveBeenCalledTimes(2);
});

it("waits for the saved position and enabled controls before returning focus once", () => {
  const { render, management, snapshot } = page();
  const tree = render();
  const list = byLabel(tree, "Connected providers").ref as { current: unknown };
  const focus = vi.fn();
  const control = { disabled: true, focus };
  const row = {
    querySelector: (selector: string) => (selector === '[data-order="up"]' ? control : null),
  };
  list.current = {
    querySelector: (selector: string) => (selector === '[data-provider="droid"]' ? row : null),
  };
  const flush = () => {
    render();
    for (const effect of hooks.effects) effect();
  };
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  try {
    press(byLabel(tree, "Move Droid up"));
    flush();
    expect(focus).not.toHaveBeenCalled();
    Object.assign(management, { pending: true });
    Object.assign(snapshot.agentSetup ?? {}, { enabled: ["claude", "droid", "codex"] });
    flush();
    expect(focus).not.toHaveBeenCalled();
    Object.assign(management, { pending: false });
    control.disabled = false;
    flush();
    flush();
    expect(focus).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("moves the focused row with Alt+ArrowUp and Alt+ArrowDown and ignores other keys", () => {
  const { act, render } = page();
  const key = (id: string, key: string, altKey = true, order = "handle") => {
    const event = {
      key,
      altKey,
      target: { getAttribute: () => order },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    (row(render(), id).onKeyDown as (value: typeof event) => void)(event);
    return event;
  };
  expect(key("droid", "ArrowUp").preventDefault).toHaveBeenCalled();
  expect(act).toHaveBeenLastCalledWith({ type: "move", provider: "droid", index: 1 });
  key("claude", "ArrowDown", true, "down");
  expect(act).toHaveBeenLastCalledWith({ type: "move", provider: "claude", index: 1 });
  expect(key("claude", "ArrowUp").preventDefault).not.toHaveBeenCalled();
  expect(key("codex", "ArrowUp", false).preventDefault).not.toHaveBeenCalled();
  expect(key("droid", "ArrowDown").preventDefault).not.toHaveBeenCalled();
  expect(act).toHaveBeenCalledTimes(2);
});

it("drags a row by its handle and drops it at another row's position", () => {
  const { act, render } = page();
  const data = new Map<string, string>();
  const transfer = {
    types: [] as string[],
    effectAllowed: "",
    setData: (type: string, value: string) => {
      data.set(type, value);
      transfer.types.push(type);
    },
    getData: (type: string) => data.get(type) ?? "",
    setDragImage: vi.fn(),
  };
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  try {
    const handle = byLabel(render(), "Reorder Droid, position 3 of 3");
    (handle.onDragStart as (event: unknown) => void)({
      dataTransfer: transfer,
      currentTarget: { closest: () => ({}) },
    });
    expect(transfer.types).toEqual([PROVIDER_DRAG_TYPE]);
    expect(transfer.effectAllowed).toBe("move");
    expect(row(render(), "droid")["data-dragging"]).toBe("true");
    const over = { dataTransfer: transfer, preventDefault: vi.fn() };
    (row(render(), "claude").onDragOver as (event: unknown) => void)(over);
    expect(over.preventDefault).toHaveBeenCalled();
    (row(render(), "claude").onDrop as (event: unknown) => void)({
      dataTransfer: transfer,
      preventDefault: vi.fn(),
    });
    expect(act).toHaveBeenLastCalledWith({ type: "move", provider: "droid", index: 0 });
    expect(status(render())).toBe("Droid moved to position 1 of 3. Droid is now the primary.");
    expect(row(render(), "droid")["data-dragging"]).toBeUndefined();
    // A drop of anything else, or onto the dragged row itself, moves nothing.
    const other = { types: ["text/plain"], getData: () => "" };
    const ignored = { dataTransfer: other, preventDefault: vi.fn() };
    (row(render(), "claude").onDragOver as (event: unknown) => void)(ignored);
    (row(render(), "claude").onDrop as (event: unknown) => void)(ignored);
    expect(ignored.preventDefault).not.toHaveBeenCalled();
    (row(render(), "droid").onDrop as (event: unknown) => void)({
      dataTransfer: transfer,
      preventDefault: vi.fn(),
    });
    expect(act).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("computes keyboard targets and announcements as pure rules", () => {
  expect(orderKeyTarget("ArrowUp", true, 1, 3)).toBe(0);
  expect(orderKeyTarget("ArrowDown", true, 1, 3)).toBe(2);
  expect(orderKeyTarget("ArrowUp", true, 0, 3)).toBeUndefined();
  expect(orderKeyTarget("ArrowDown", true, 2, 3)).toBeUndefined();
  expect(orderKeyTarget("ArrowDown", false, 0, 3)).toBeUndefined();
  expect(orderKeyTarget("ArrowLeft", true, 1, 3)).toBeUndefined();
  expect(moveAnnouncement("Claude", 1, 2)).toBe("Claude moved to position 2 of 2.");
});

it("allows non-primary reordering while primaryBlockedReason is set and blocks moves touching position 1", () => {
  const { act, render } = page(
    null,
    "Finish or stop active agent work before changing the primary provider",
  );
  const tree = render();
  // Moves touching position 1 are disabled.
  expect(byLabel(tree, "Move Claude down").disabled).toBe(true);
  expect(byLabel(tree, "Move Codex up").disabled).toBe(true);
  expect(byLabel(tree, "Reorder Claude, position 1 of 3").disabled).toBe(true);
  // Moves among non-primary positions stay enabled.
  expect(byLabel(tree, "Move Codex down").disabled).toBe(false);
  expect(byLabel(tree, "Move Droid up").disabled).toBe(false);
  expect(byLabel(tree, "Reorder Codex, position 2 of 3").disabled).toBe(false);
  expect(byLabel(tree, "Reorder Droid, position 3 of 3").disabled).toBe(false);
  press(byLabel(tree, "Move Codex up"));
  press(byLabel(tree, "Move Claude down"));
  expect(act).not.toHaveBeenCalled();
  press(byLabel(tree, "Move Codex down"));
  expect(act).toHaveBeenCalledExactlyOnceWith({ type: "move", provider: "codex", index: 2 });
});
