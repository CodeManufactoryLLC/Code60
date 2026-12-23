import { expect, it } from "vitest";
import { type PreviewBackend, PreviewEditorHost } from "./preview-editor-host.js";

class FakeElement {
  parent: FakeContainer | undefined;
  remove() {
    this.parent = undefined;
  }
}

class FakeContainer {
  appendChild(element: FakeElement) {
    element.parent = this;
  }
}

class FakeModel {
  disposed = false;
  writes = 0;
  constructor(
    public text: string,
    readonly path: string,
  ) {}
  setValue(text: string) {
    this.text = text;
    this.writes += 1;
  }
  dispose() {
    this.disposed = true;
  }
}

class FakeEditor {
  model: FakeModel | null = null;
  scroll = 0;
  disposed = false;
  setModel(model: FakeModel | null) {
    this.model = model;
    this.scroll = 0;
  }
  saveViewState() {
    return { scroll: this.scroll };
  }
  restoreViewState(view: { scroll: number }) {
    this.scroll = view.scroll;
  }
  dispose() {
    this.disposed = true;
  }
}

function setup(limit?: number) {
  const editors: FakeEditor[] = [];
  const models: FakeModel[] = [];
  const elements: FakeElement[] = [];
  const backend: PreviewBackend<FakeElement> = {
    createElement() {
      const element = new FakeElement();
      elements.push(element);
      return element;
    },
    createEditor() {
      const editor = new FakeEditor();
      editors.push(editor);
      return {
        setModel: (model) => editor.setModel(model as FakeModel | null),
        saveViewState: () => editor.saveViewState(),
        restoreViewState: (view) => editor.restoreViewState(view as { scroll: number }),
        dispose: () => editor.dispose(),
      };
    },
    createModel(text, path) {
      const model = new FakeModel(text, path);
      models.push(model);
      return model;
    },
  };
  const host = new PreviewEditorHost<FakeElement>(limit);
  const file = (path: string, text = path) => ({ key: path, path, text });
  return { host, backend, editors, models, elements, file };
}

it("shows every document of a panel in one editor and keeps one model per document", () => {
  const { host, backend, editors, models, elements, file } = setup();
  const first = new FakeContainer();
  const second = new FakeContainer();
  host.show(backend, first, file("a.ts"));
  host.release(first);
  expect(elements[0]?.parent).toBeUndefined();
  host.show(backend, second, file("b.ts"));
  host.release(second);
  host.show(backend, first, file("a.ts"));
  expect(editors).toHaveLength(1);
  expect(models.map((model) => model.path)).toEqual(["a.ts", "b.ts"]);
  expect(models.map((model) => model.writes)).toEqual([0, 0]);
  expect(editors[0]?.model).toBe(models[0]);
  expect(elements[0]?.parent).toBe(first);
});

it("keeps two sources of one path as separate documents", () => {
  const { host, backend, models } = setup();
  const container = new FakeContainer();
  host.show(backend, container, { key: "file:a.ts", path: "a.ts", text: "now" });
  host.show(backend, container, { key: "review:1:a.ts", path: "a.ts", text: "then" });
  host.show(backend, container, { key: "file:a.ts", path: "a.ts", text: "now" });
  expect(models.map((model) => model.text)).toEqual(["now", "then"]);
});

it("returns a preview to the scroll position it was released at", () => {
  const { host, backend, editors, file } = setup();
  const container = new FakeContainer();
  const view = { current: null as unknown };
  host.show(backend, container, file("a.ts"), view);
  const editor = editors[0] as FakeEditor;
  editor.scroll = 40;
  host.release(container, view);
  expect(view.current).toEqual({ scroll: 40 });
  host.show(backend, container, file("b.ts"));
  expect(editor.scroll).toBe(0);
  host.release(container);
  host.show(backend, container, file("a.ts"), view);
  expect(editor.scroll).toBe(40);
  expect(view.current).toBeNull();
});

it("writes changed contents into the shown document without losing its scroll position", () => {
  const { host, backend, editors, models, file } = setup();
  const container = new FakeContainer();
  host.show(backend, container, file("a.ts", "one"));
  const editor = editors[0] as FakeEditor;
  editor.scroll = 12;
  host.show(backend, container, file("a.ts", "two"));
  expect(models).toHaveLength(1);
  expect(models[0]?.text).toBe("two");
  expect(editor.scroll).toBe(12);
  host.show(backend, container, file("a.ts", "two"));
  expect(models[0]?.writes).toBe(1);
});

it("drops the least recently shown models past the limit, never the shown one", () => {
  const { host, backend, models, file } = setup(2);
  const container = new FakeContainer();
  for (const path of ["a.ts", "b.ts", "a.ts", "c.ts"]) host.show(backend, container, file(path));
  expect(models.map((model) => [model.path, model.disposed])).toEqual([
    ["a.ts", false],
    ["b.ts", true],
    ["c.ts", false],
  ]);
  host.show(backend, container, file("b.ts"));
  expect(models.at(-1)?.path).toBe("b.ts");
  expect(models[0]?.disposed).toBe(true);
});

it("ignores a release from a container that no longer holds the editor", () => {
  const { host, backend, elements, file } = setup();
  const first = new FakeContainer();
  const second = new FakeContainer();
  const view = { current: null as unknown };
  host.show(backend, first, file("a.ts"));
  host.show(backend, second, file("b.ts"));
  host.release(first, view);
  expect(elements[0]?.parent).toBe(second);
  expect(view.current).toBeNull();
});

it("frees the editor and its models on dispose and builds them again when shown", () => {
  const { host, backend, editors, models, file } = setup();
  const container = new FakeContainer();
  host.show(backend, container, file("a.ts"));
  host.dispose();
  host.release(container);
  expect(editors[0]?.disposed).toBe(true);
  expect(models[0]?.disposed).toBe(true);
  host.show(backend, container, file("a.ts"));
  expect(editors).toHaveLength(2);
  expect(editors[1]?.model).toBe(models[1]);
});
