import type { DependencyList } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MonacoPreview from "./monaco-preview.js";
import { PreviewEditorHost } from "./preview-editor-host.js";

type Slot = { value?: unknown; dependencies?: DependencyList; cleanup?: unknown };
const hooks = vi.hoisted(() => ({
  slots: [] as Slot[],
  index: 0,
  context: null as unknown,
  container: undefined as unknown,
  // False stands for the first paint: layout effects have run, passive ones not yet.
  passive: true,
}));
const monaco = vi.hoisted(() => {
  const state = {
    editors: [] as {
      element: unknown;
      model: unknown;
      scroll: number;
      disposed: boolean;
    }[],
    models: [] as { text: string; language: string; disposed: boolean }[],
  };
  return {
    state,
    editor: {
      create(element: unknown) {
        const editor = { element, model: null as unknown, scroll: 0, disposed: false };
        state.editors.push(editor);
        return {
          setModel(model: unknown) {
            editor.model = model;
            editor.scroll = 0;
          },
          getModel: () => ({ getLineCount: () => 100 }),
          setPosition: vi.fn(),
          revealLineInCenter: (line: number) => {
            editor.scroll = line;
          },
          saveViewState: () => ({ scroll: editor.scroll }),
          restoreViewState(view: { scroll: number }) {
            editor.scroll = view.scroll;
          },
          dispose() {
            editor.disposed = true;
          },
        };
      },
      createModel(text: string, language: string) {
        const model = { text, language, disposed: false };
        state.models.push(model);
        return {
          ...model,
          setValue(next: string) {
            model.text = next;
          },
          dispose() {
            model.disposed = true;
          },
        };
      },
    },
  };
});

// Supporting lifecycle test only. The real editor, DOM and layout are covered by the browser test.
vi.mock("./monaco-runtime.js", () => ({
  monaco,
  useMonacoTheme: () => {},
  fileLanguage: (path: string) => path.split(".").at(-1),
}));
vi.mock("react", async (original) => {
  const slot = () => {
    const index = hooks.index++;
    hooks.slots[index] ??= {};
    return hooks.slots[index];
  };
  return {
    ...(await original<typeof import("react")>()),
    useContext: () => hooks.context,
    useState: (initial: () => unknown) => {
      const state = slot();
      if (!Object.hasOwn(state, "value")) state.value = initial();
      return [state.value];
    },
    useRef: (initial: unknown) => {
      const state = slot();
      // The container ref is the only one that starts empty; React would attach it before effects.
      state.value ??= { current: initial === null ? hooks.container : initial };
      return state.value;
    },
    useEffect: (effect: () => unknown, dependencies: DependencyList) => {
      if (hooks.passive) run(effect, dependencies);
      else slot();
    },
    useLayoutEffect: run,
  };
  function run(effect: () => unknown, dependencies: DependencyList) {
    const state = slot();
    const before = state.dependencies;
    if (before && dependencies.every((value, index) => Object.is(value, before[index]))) return;
    if (typeof state.cleanup === "function") state.cleanup();
    state.dependencies = dependencies;
    state.cleanup = effect();
  }
});

class FakeElement {
  className = "";
  parent: FakeElement | undefined;
  appendChild(child: FakeElement) {
    child.parent = this;
  }
  remove() {
    this.parent = undefined;
  }
}

const container = new FakeElement();
function render(props: Parameters<typeof MonacoPreview>[0]) {
  hooks.index = 0;
  MonacoPreview(props);
}
function onlyEditor() {
  const [editor] = monaco.state.editors;
  if (!editor) throw new Error("No editor was created");
  return { editor, element: editor.element as FakeElement };
}
function unmount() {
  for (const slot of hooks.slots) if (typeof slot.cleanup === "function") slot.cleanup();
  hooks.slots = [];
}

beforeEach(() => {
  hooks.slots = [];
  hooks.context = null;
  hooks.container = container;
  hooks.passive = true;
  monaco.state.editors.length = 0;
  monaco.state.models.length = 0;
  vi.stubGlobal("document", { createElement: () => new FakeElement() });
});
afterEach(() => vi.unstubAllGlobals());

it("shows a file in a read-only editor of its own and frees it when it leaves", () => {
  const viewState = { current: null };
  render({ text: "one", path: "a.ts", viewState });
  const { editor, element } = onlyEditor();
  expect(element.className).toBe("file-preview-editor-host");
  expect(element.parent).toBe(container);
  expect(monaco.state.models).toEqual([{ text: "one", language: "ts", disposed: false }]);
  render({ text: "two", path: "a.ts", viewState });
  expect(monaco.state.models).toEqual([{ text: "two", language: "ts", disposed: false }]);
  editor.scroll = 30;
  unmount();
  expect(viewState.current).toEqual({ scroll: 30 });
  expect(editor.disposed).toBe(true);
  expect(monaco.state.models[0]?.disposed).toBe(true);
});

it("borrows its panel's editor, keeps it alive and tells two sources of a path apart", () => {
  hooks.context = new PreviewEditorHost();
  const viewState = { current: null };
  render({ text: "now", path: "a.ts", document: "file:a.ts", viewState });
  const { editor, element } = onlyEditor();
  editor.scroll = 12;
  unmount();
  expect(element.parent).toBeUndefined();
  expect(editor.disposed).toBe(false);
  render({ text: "then", path: "a.ts", document: "review:1:a.ts" });
  unmount();
  render({ text: "now", path: "a.ts", document: "file:a.ts", viewState });
  expect(monaco.state.editors).toHaveLength(1);
  expect(monaco.state.models.map((model) => model.text)).toEqual(["now", "then"]);
  expect(editor.scroll).toBe(12);
  expect(viewState.current).toBeNull();
});

it("puts the editor and its document in place before the first paint", () => {
  hooks.context = new PreviewEditorHost();
  hooks.passive = false;
  render({ text: "one", path: "a.ts" });
  const { editor, element } = onlyEditor();
  expect(element.parent).toBe(container);
  expect(editor.model).toMatchObject({ text: "one" });
});

it("swaps the model in the mounted editor on a file switch and keeps each file's scroll", () => {
  hooks.context = new PreviewEditorHost();
  const first = { current: null };
  const second = { current: null };
  render({ text: "a", path: "a.ts", viewState: first });
  const { editor, element } = onlyEditor();
  editor.scroll = 25;
  render({ text: "b", path: "b.ts", viewState: second });
  expect(element.parent).toBe(container);
  expect(editor.model).toMatchObject({ text: "b" });
  expect(first.current).toEqual({ scroll: 25 });
  editor.scroll = 7;
  render({ text: "a", path: "a.ts", viewState: first });
  expect(editor.model).toMatchObject({ text: "a" });
  expect(editor.scroll).toBe(25);
  expect(second.current).toEqual({ scroll: 7 });
  expect(monaco.state.editors).toHaveLength(1);
});

it("reveals tool locations once and clamps them to the file", () => {
  const props = { path: "file", text: "lines", reveal: { line: 120 } };
  render(props);
  const { editor } = onlyEditor();
  expect(editor.scroll).toBe(100);
  editor.scroll = 30;
  render(props);
  expect(editor.scroll).toBe(30);
  render({ ...props, reveal: { line: 2 } });
  expect(editor.scroll).toBe(2);
  unmount();
});

it("keeps a location tab's scroll until the person follows a link again", () => {
  hooks.context = new PreviewEditorHost();
  const first = { path: "a.ts", text: "one", reveal: { line: 2 }, viewState: { current: null } };
  const second = { path: "b.ts", text: "two", viewState: { current: null } };
  render(first);
  const { editor } = onlyEditor();
  expect(editor.scroll).toBe(2);
  editor.scroll = 30;
  render(second);
  expect(first.viewState.current).toEqual({ scroll: 30 });
  render(first);
  expect(editor.scroll).toBe(30);
  unmount();
  render(first);
  expect(editor.scroll).toBe(30);
  render({ ...first, reveal: { line: 2 } });
  expect(editor.scroll).toBe(2);
  unmount();
});
