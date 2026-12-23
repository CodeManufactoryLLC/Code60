/**
 * A minimal hook runtime for renderer tests, which have no DOM. It runs a component or
 * hook as a plain function, keeps its state between renders and runs its effects, so
 * tests can drive real event handlers and effects against small fake elements.
 */
type Cleanup = undefined | (() => void);
interface Effect {
  deps: readonly unknown[] | undefined;
  cleanup: Cleanup;
}

export function createHookHarness() {
  let slots: unknown[] = [];
  let index = 0;
  let queued: (() => void)[] = [];
  const same = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
    !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const slot = <T>(create: () => T): T => {
    const at = index++;
    if (!(at in slots)) slots[at] = create();
    return slots[at] as T;
  };
  // biome-ignore lint/suspicious/noConfusingVoidType: effects may return nothing, as in React's own signature.
  const effect = (run: () => Cleanup | void, deps?: readonly unknown[]) => {
    const state = slot<Effect>(() => ({ deps: undefined, cleanup: undefined }));
    if (same(state.deps, deps)) return;
    queued.push(() => {
      state.cleanup?.();
      state.deps = deps;
      state.cleanup = run() ?? undefined;
    });
  };
  const hooks = {
    useState<T>(initial: T | (() => T)) {
      const state = slot(() => {
        const cell = {
          value: typeof initial === "function" ? (initial as () => T)() : initial,
          set(next: T | ((current: T) => T)) {
            cell.value =
              typeof next === "function" ? (next as (current: T) => T)(cell.value) : next;
          },
        };
        return cell;
      });
      return [state.value, state.set] as const;
    },
    useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S) {
      const state = slot(() => {
        const cell = {
          value: initial,
          dispatch(action: A) {
            cell.value = reducer(cell.value, action);
          },
        };
        return cell;
      });
      return [state.value, state.dispatch] as const;
    },
    useRef<T>(initial: T) {
      return slot(() => ({ current: initial }));
    },
    useId() {
      const at = index;
      return slot(() => `id${at}`);
    },
    useMemo<T>(create: () => T, deps: readonly unknown[]) {
      const state = slot(() => ({
        deps: undefined as readonly unknown[] | undefined,
        value: undefined as T,
      }));
      if (!same(state.deps, deps)) {
        state.deps = deps;
        state.value = create();
      }
      return state.value;
    },
    useCallback<T>(callback: T, deps: readonly unknown[]) {
      return hooks.useMemo(() => callback, deps);
    },
    useContext<T>(context: { _currentValue: T }) {
      return context._currentValue;
    },
    useSyncExternalStore<T>(_subscribe: unknown, snapshot: () => T) {
      return snapshot();
    },
    useEffect: effect,
    useLayoutEffect: effect,
  };
  return {
    hooks,
    /**
     * Run the component with its retained state, attach refs as a renderer would,
     * then run its changed effects.
     */
    render<T>(component: () => T, attach?: (output: T) => void): T {
      index = 0;
      queued = [];
      const output = component();
      attach?.(output);
      for (const run of queued) run();
      return output;
    },
    unmount() {
      for (const value of slots) {
        const cleanup = (value as Effect | undefined)?.cleanup;
        if (typeof cleanup === "function") cleanup();
      }
      slots = [];
    },
  };
}

interface ElementLike {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
}
const isElement = (node: unknown): node is ElementLike =>
  !!node && typeof node === "object" && "props" in node && "type" in node;

/** Every element in a rendered tree, in document order, without invoking child components. */
export function elements(node: unknown): ElementLike[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isElement(node)) return [];
  return [node, ...elements(node.props.children)];
}
