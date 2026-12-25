import type { DependencyList } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import MonacoDiff from "./monaco-diff.js";

type Slot = { value?: unknown; dependencies?: DependencyList; cleanup?: unknown };
const hooks = vi.hoisted(() => ({
  slots: [] as Slot[],
  index: 0,
  // False stands for the first paint: layout effects have run, passive ones not yet.
  passive: true,
}));
const monaco = vi.hoisted(() => {
  const state = {
    editors: [] as { model: unknown; disposed: boolean }[],
    models: [] as { text: string; disposed: boolean }[],
  };
  const selected: ((event: unknown) => void)[] = [];
  const pane = {
    onDidChangeCursorSelection: (listener: (event: unknown) => void) => {
      selected.push(listener);
      return { dispose() {} };
    },
    updateOptions() {},
  };
  return {
    state,
    selected,
    editor: {
      createDiffEditor() {
        const editor = { model: null as unknown, disposed: false };
        state.editors.push(editor);
        const modified = {
          ...pane,
          onDidContentSizeChange: () => ({ dispose() {} }),
          getContentHeight: () =>
            (editor.model as { modified: { text: string } } | null)?.modified.text.split("\n")
              .length ?? 0,
        };
        return {
          getOriginalEditor: () => pane,
          getModifiedEditor: () => modified,
          setModel(model: unknown) {
            editor.model = model;
          },
          saveViewState: () => null,
          restoreViewState() {},
          dispose() {
            editor.disposed = true;
          },
        };
      },
      createModel(text: string) {
        const model = { text, disposed: false };
        state.models.push(model);
        return Object.assign(model, {
          dispose() {
            model.disposed = true;
          },
        });
      },
    },
  };
});

// Supporting lifecycle test only. The real editor, DOM and layout are covered by the browser test.
vi.mock("./monaco-runtime.js", () => ({
  monaco,
  useMonacoTheme: () => {},
  fileLanguage: () => "plaintext",
}));
vi.mock("react", async (original) => {
  const slot = () => {
    const index = hooks.index++;
    hooks.slots[index] ??= {};
    return hooks.slots[index];
  };
  function run(effect: () => unknown, dependencies: DependencyList) {
    const state = slot();
    const before = state.dependencies;
    if (before && dependencies.every((value, index) => Object.is(value, before[index]))) return;
    if (typeof state.cleanup === "function") state.cleanup();
    state.dependencies = dependencies;
    state.cleanup = effect();
  }
  return {
    ...(await original<typeof import("react")>()),
    useState: (initial: unknown) => {
      const state = slot();
      if (!Object.hasOwn(state, "value")) state.value = initial;
      return [state.value, (next: unknown) => (state.value = next)];
    },
    useRef: (initial: unknown) => {
      const state = slot();
      state.value ??= { current: initial === null ? {} : initial };
      return state.value;
    },
    useEffect: (effect: () => unknown, dependencies: DependencyList) => {
      if (hooks.passive) run(effect, dependencies);
      else slot();
    },
    useLayoutEffect: run,
  };
});

type Tree = { props: { style?: { height: number }; children?: unknown } };
function actions(props: Parameters<typeof MonacoDiff>[0]) {
  hooks.index = 0;
  const tree = MonacoDiff(props) as unknown as Tree;
  return renderToStaticMarkup((tree.props.children as unknown[])[1] as never);
}
function render(props: Parameters<typeof MonacoDiff>[0]) {
  hooks.index = 0;
  const tree = MonacoDiff(props) as unknown as Tree;
  const [editor] = tree.props.children as Tree[];
  return editor?.props.style?.height;
}
const file = (address: string, modified: string) => ({
  address,
  path: `${address}.ts`,
  original: "",
  modified,
});

beforeEach(() => {
  hooks.slots = [];
  hooks.passive = false;
  monaco.state.editors.length = 0;
  monaco.state.models.length = 0;
  monaco.selected.length = 0;
});

it("builds, fills and sizes the diff editor before the first paint", () => {
  render(file("a", "one"));
  expect(monaco.state.editors).toHaveLength(1);
  expect(monaco.state.editors[0]?.model).toMatchObject({ modified: { text: "one" } });
  // The next render, still before paint, already has the content's height instead of 240px.
  expect(render(file("a", "one"))).toBe(160);
  const tall = Array.from({ length: 300 }, (_, line) => line).join("\n");
  render(file("b", tall));
  expect(render(file("b", tall))).toBe(320);
});

it("swaps models in the one mounted diff editor on a file switch", () => {
  render(file("a", "one"));
  render(file("b", "two"));
  expect(monaco.state.editors).toHaveLength(1);
  expect(monaco.state.editors[0]?.disposed).toBe(false);
  expect(monaco.state.editors[0]?.model).toMatchObject({ modified: { text: "two" } });
  expect(monaco.state.models.map((model) => model.disposed)).toEqual([true, true, false, false]);
});

it("offers no Add to chat for a selection in the previous file's diff while the next one loads", () => {
  const onAddToChat = vi.fn();
  const props = { ...file("a", "one\ntwo"), onAddToChat };
  render(props);
  const range = {
    isEmpty: () => false,
    startLineNumber: 1,
    endLineNumber: 2,
    endColumn: 4,
  };
  monaco.selected[1]?.({ selection: range });
  expect(actions(props)).toContain("modified lines 1-2");
  const loading = actions({ ...props, loading: true });
  expect(loading).toMatch(/<button[^>]*disabled=""[^>]*>Add to chat<\/button>/);
  expect(loading).toContain('role="status">Loading file…');
  expect(loading).not.toContain("modified lines 1-2");
});
