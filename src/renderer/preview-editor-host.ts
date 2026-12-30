import { createContext } from "react";

export interface PreviewModel {
  setValue(text: string): void;
  dispose(): void;
}

export interface PreviewEditor {
  setModel(model: PreviewModel | null): void;
  saveViewState(): unknown;
  restoreViewState(view: unknown): void;
  revealLine?(line: number): void;
  dispose(): void;
}

interface PreviewElement {
  remove(): void;
}

interface PreviewContainer<Element> {
  appendChild(element: Element): unknown;
}

/** What the host needs from Monaco, so the host itself loads without it and tests without a DOM. */
export interface PreviewBackend<Element extends PreviewElement = HTMLElement> {
  createElement(): Element;
  createEditor(element: Element): PreviewEditor;
  createModel(text: string, path: string): PreviewModel;
}

export interface PreviewDocument {
  /** Identifies the document among everything this host shows; two sources of one path differ. */
  key: string;
  path: string;
  text: string;
}

/** Scroll and selection kept for a preview while it is not shown. */
export interface PreviewViewRef {
  current: unknown;
}

/** Models kept per host; the least recently shown is dropped first. */
const previewModelLimit = 20;

/**
 * One read-only editor and one model per document for a panel of previews. Showing another
 * document moves the editor's element and swaps its model instead of building an editor again.
 */
export class PreviewEditorHost<Element extends PreviewElement = HTMLElement> {
  private surface: { element: Element; editor: PreviewEditor } | undefined;
  private container: PreviewContainer<Element> | undefined;
  private shown: string | undefined;
  // Where the shown document's scroll and selection go when another document replaces it.
  private shownView: PreviewViewRef | undefined;
  // Insertion order is recency order: showing a document moves it to the end.
  private models = new Map<string, { model: PreviewModel; text: string }>();

  constructor(private readonly limit = previewModelLimit) {}

  // A link click creates a fresh tab object, even for another click on the same
  // line. Selecting an existing tab reuses it and must restore the saved view.
  private readonly revealed = new WeakSet<{ line?: number }>();

  revealLocation(target: { line?: number }) {
    if (!target.line || !this.surface || this.revealed.has(target)) return;
    this.surface.editor.revealLine?.(target.line);
    this.revealed.add(target);
  }

  show(
    backend: PreviewBackend<Element>,
    container: PreviewContainer<Element>,
    document: PreviewDocument,
    view?: PreviewViewRef,
  ): void {
    if (!this.surface) {
      const element = backend.createElement();
      this.surface = { element, editor: backend.createEditor(element) };
    }
    const { element, editor } = this.surface;
    if (this.container !== container) {
      container.appendChild(element);
      this.container = container;
    }
    let entry = this.models.get(document.key);
    this.models.delete(document.key);
    entry ??= { model: backend.createModel(document.text, document.path), text: document.text };
    this.models.set(document.key, entry);
    const switched = this.shown !== document.key;
    if (switched) {
      if (this.shownView && this.shown !== undefined)
        this.shownView.current = editor.saveViewState();
      editor.setModel(entry.model);
      this.shown = document.key;
    }
    this.shownView = view;
    if (entry.text !== document.text) {
      // New contents of the document already on screen keep its scroll and selection.
      const kept = switched ? null : editor.saveViewState();
      entry.model.setValue(document.text);
      entry.text = document.text;
      if (kept) editor.restoreViewState(kept);
    }
    if (view?.current) {
      editor.restoreViewState(view.current);
      view.current = null;
    }
    for (const [key, old] of this.models) {
      if (this.models.size <= this.limit) break;
      if (key === this.shown) continue;
      old.model.dispose();
      this.models.delete(key);
    }
  }

  /** Takes the editor out of `container`, keeping the editor and its models for the next show. */
  release(container: PreviewContainer<Element>, view = this.shownView): void {
    if (!this.surface || this.container !== container) return;
    if (view) view.current = this.surface.editor.saveViewState();
    this.shownView = undefined;
    this.surface.element.remove();
    this.container = undefined;
  }

  /** Frees the editor and every model. The host builds them again if it is shown afterwards. */
  dispose(): void {
    this.surface?.editor.dispose();
    this.surface?.element.remove();
    for (const { model } of this.models.values()) model.dispose();
    this.models.clear();
    this.surface = undefined;
    this.container = undefined;
    this.shown = undefined;
    this.shownView = undefined;
  }
}

/** The host a panel shares among its previews. Without one, a preview owns its own. */
export const PreviewEditorContext = createContext<PreviewEditorHost | null>(null);
