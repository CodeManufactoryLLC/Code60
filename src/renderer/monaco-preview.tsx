import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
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
      revealLine: (line) => {
        const at = Math.min(line, instance.getModel()?.getLineCount() ?? 1);
        instance.setPosition({ lineNumber: at, column: 1 });
        instance.revealLineInCenter(at);
      },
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
  reveal,
  viewState,
}: {
  text: string;
  path: string;
  /** Identifies the document within its panel when a path alone does not. Defaults to `path`. */
  document?: string;
  reveal?: { line?: number } | undefined;
  viewState?: { current: PreviewViewState | null } | undefined;
}) {
  useMonacoTheme();
  const container = useRef<HTMLDivElement>(null);
  const shared = useContext(PreviewEditorContext);
  const [own] = useState(() => new PreviewEditorHost());
  const host = shared ?? own;
  // Layout effects place the editor before the browser paints, so a switch never shows it empty.
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    return () => host.release(element);
  }, [host]);
  useEffect(() => () => own.dispose(), [own]);
  // Another document swaps the model in the mounted editor; the host keeps each one's scroll.
  useLayoutEffect(() => {
    if (!container.current) return;
    host.show(backend, container.current, { key, path, text }, viewState);
  }, [host, key, path, text, viewState]);
  useLayoutEffect(() => {
    if (reveal?.line) host.revealLine(reveal.line);
  }, [host, reveal]);
  return <div className="file-preview-editor" ref={container} />;
}
