import type { EffectCallback, ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import { AgentSetupWizard, SETUP_OPEN_WAIT_MS } from "./agent-setup.js";

const hooks = vi.hoisted(() => ({
  refs: [] as { current: unknown }[],
  index: 0,
  effects: [] as EffectCallback[],
  setters: [] as ReturnType<typeof vi.fn>[],
  /** Values for the wizard's state hooks, by call order, in place of their initial values. */
  states: new Map<number, unknown>(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: (value: unknown) => {
    const index = hooks.index++;
    const existing = hooks.refs[index];
    if (existing) return existing;
    const ref = { current: value };
    hooks.refs[index] = ref;
    return ref;
  },
  useId: () => "provider-code-form",
  useState: (value: unknown) => {
    const index = hooks.setters.length;
    const set = vi.fn();
    hooks.setters.push(set);
    return [hooks.states.has(index) ? hooks.states.get(index) : value, set];
  },
  useEffect: (effect: EffectCallback) => {
    hooks.effects.push(effect);
  },
  useCallback: (fn: unknown) => fn,
}));
afterEach(() => {
  hooks.refs = [];
  hooks.index = 0;
  hooks.effects = [];
  hooks.setters = [];
  hooks.states = new Map();
});
it("begins once after a previously retiring session clears, without resurrecting a closing dialog", async () => {
  let release = () => {};
  const abandoned = new Promise<void>((resolve) => {
    release = resolve;
  });
  const begin = vi.fn(async () => {}),
    abandon = vi.fn(() => abandoned),
    close = vi.fn();
  const api = {
    beginAgentSetup: begin,
    abandonAgentSetup: abandon,
  } as unknown as ApplicationClient;
  const previous = {
    revision: 10,
    agentSetup: { session: { id: "previous", phase: "select", verified: [] }, providers: [] },
  } as unknown as Snapshot;
  const empty = { revision: 11, agentSetup: { providers: [] } } as unknown as Snapshot;
  const render = (snapshot: Snapshot) => {
    hooks.index = 0;
    hooks.effects = [];
    const tree = AgentSetupWizard({
      api,
      snapshot,
      mode: "primary",
      onClose: close,
    }) as ReactElement<{ onClose(): void }>;
    for (const effect of hooks.effects) effect();
    return tree;
  };
  render(previous).props.onClose();
  expect(abandon).toHaveBeenCalledExactlyOnceWith({ sessionId: "previous" });
  render(empty);
  expect(begin).not.toHaveBeenCalled();
  release();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  // A new mounted wizard receives one stale snapshot before its removal arrives.
  hooks.refs = [];
  render(previous);
  expect(begin).not.toHaveBeenCalled();
  render(empty);
  expect(begin).toHaveBeenCalledExactlyOnceWith({ mode: "primary" });
  render(empty);
  expect(begin).toHaveBeenCalledOnce();
});

it("opens once the session and its install scan are in, or after a bound, and stays open", () => {
  const api = { beginAgentSetup: vi.fn(async () => {}) } as unknown as ApplicationClient;
  const session = { id: "current", phase: "select", verified: [] };
  const scanning = { ...session, scanning: true };
  const at = (agentSetup: object) => ({ revision: 2, agentSetup }) as unknown as Snapshot;
  const render = (snapshot: Snapshot) => {
    hooks.index = 0;
    hooks.effects = [];
    hooks.setters = [];
    const tree = AgentSetupWizard({ api, snapshot, mode: "add", onClose: () => {} });
    const cleanups = hooks.effects.map((effect) => effect());
    return { tree, cleanups };
  };
  // Before the session, and while its scan runs, the choice list would still change.
  expect(render(at({ providers: [] })).tree).toBeNull();
  expect(render(at({ providers: [], session: scanning })).tree).toBeNull();
  expect(render(at({ providers: [], session })).tree).not.toBeNull();
  // Once shown, a new session (Add another provider) never hides the dialog again.
  expect(render(at({ providers: [], session: scanning })).tree).not.toBeNull();
  // A stalled scan opens the dialog after the bound; a dialog that opens first clears the timer.
  vi.useFakeTimers();
  try {
    hooks.refs = [];
    const held = render(at({ providers: [], session: scanning }));
    expect(held.tree).toBeNull();
    vi.advanceTimersByTime(SETUP_OPEN_WAIT_MS);
    expect(hooks.setters.some((set) => set.mock.calls.some(([value]) => value === true))).toBe(
      true,
    );
    hooks.refs = [];
    const cleared = render(at({ providers: [], session: scanning }));
    for (const stop of cleared.cleanups) if (typeof stop === "function") stop();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the progress bar's space once connected, so the status line does not move up", () => {
  const api = { beginAgentSetup: vi.fn(async () => {}) } as unknown as ApplicationClient;
  const providers = [{ id: "claude", name: "Claude", logo: "claude", guidance: "g" }];
  const session = { id: "current", candidate: "claude", phase: "success", verified: ["claude"] };
  const snapshot = {
    revision: 2,
    agentSetup: { complete: false, primary: null, enabled: [], providers, session },
  } as unknown as Snapshot;
  // The second state hook is the connected provider.
  hooks.states.set(1, "claude");
  const tree = AgentSetupWizard({ api, snapshot, mode: "primary", onClose: () => {} });
  const found: { className?: string; "data-idle"?: boolean; children?: unknown }[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object" || !("props" in node)) return;
    const props = (node as { props: (typeof found)[number] }).props;
    if (typeof props.className === "string" && props.className.startsWith("agent-connection-"))
      found.push(props);
    for (const value of Object.values(props)) walk(value);
  };
  walk(tree);
  expect(found.map((props) => props.className)).toEqual([
    "agent-connection-progress",
    "agent-connection-status",
  ]);
  expect(found[0]?.["data-idle"]).toBe(true);
  expect(found[1]?.children).toBe("Claude connected");
});
