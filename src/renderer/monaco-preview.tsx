import { useContext, useEffect, useRef, useState } from "react";
import { fileLanguage, monaco, useMonacoTheme } from "./monaco-runtime.js";
import {
  type PreviewBackend,
  PreviewEditorContext,
  PreviewEditorHost,
} from "./preview-editor-host.js";
import { monospaceFont } from "./typography.js";

export type PreviewViewState = monaco.editor.ICodeEditorViewState;

const backend: PreviewBackend = {
  createElement() {
    const element = document.createElement("div");
    element.className = "file-preview-editor-host";
    return element;
  },
  createEditor(element) {
    const instance = monaco.editor.create(element, {
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 13,
      fontFamily: monospaceFont,
      wordWrap: "on",
      contextmenu: false,
      links: false,
      stickyScroll: { enabled: false },
      ariaLabel: "Read-only file content",
    });
    return {
      // The host only hands back models and view states this backend made.
      setModel: (model) => instance.setModel(model as monaco.editor.ITextModel | null),
      saveViewState: () => instance.saveViewState(),
      restoreViewState: (view) => instance.restoreViewState(view as PreviewViewState),
      dispose: () => instance.dispose(),
    };
  },
  createModel: (text, path) => monaco.editor.createModel(text, fileLanguage(path)),
};

export default function MonacoPreview({
  text,
  path,
  document: key = path,
  viewState,
}: {
  text: string;
  path: string;
  /** Identifies the document within its panel when a path alone does not. Defaults to `path`. */
  document?: string;
  viewState?: { current: PreviewViewState | null } | undefined;
}) {
  useMonacoTheme();
  const container = useRef<HTMLDivElement>(null);
  const retainedView = useRef(viewState);
  const shared = useContext(PreviewEditorContext);
  const [own] = useState(() => new PreviewEditorHost());
  const host = shared ?? own;
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    return () => host.release(element, retainedView.current);
  }, [host]);
  useEffect(() => () => own.dispose(), [own]);
  useEffect(() => {
    if (!container.current) return;
    host.show(backend, container.current, { key, path, text }, retainedView.current);
  }, [host, key, path, text]);
  return <div className="file-preview-editor" ref={container} />;
}
