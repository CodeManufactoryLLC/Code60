import { useEffect, useRef } from "react";
import { monaco, useMonacoTheme } from "./monaco-runtime.js";
import { monospaceFont } from "./typography.js";

/**
 * A read-only Monaco view for Mission Control panels (Snapshot JSON and Event log). Loaded on
 * demand. View state survives text refreshes; with `followTail`, the view stays at the last line
 * while the user has not scrolled up, like a terminal.
 */
export default function MissionControlMonacoPanel({
  text,
  language,
  ariaLabel,
  followTail = false,
}: {
  text: string;
  language: "json" | "plaintext";
  ariaLabel: string;
  followTail?: boolean;
}) {
  useMonacoTheme();
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const model = monaco.editor.createModel("", language);
    const instance = monaco.editor.create(container.current, {
      model,
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 12,
      fontFamily: monospaceFont,
      wordWrap: language === "plaintext" ? "on" : "off",
      folding: language === "json",
      contextmenu: false,
      links: false,
      stickyScroll: { enabled: false },
      ariaLabel,
    });
    editor.current = instance;
    return () => {
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, [language, ariaLabel]);

  useEffect(() => {
    const instance = editor.current;
    const model = instance?.getModel();
    if (!instance || !model || model.getValue() === text) return;
    const atBottom =
      instance.getScrollTop() + instance.getLayoutInfo().height >= instance.getScrollHeight() - 4;
    const view = instance.saveViewState();
    model.setValue(text);
    if (followTail && atBottom) instance.revealLine(model.getLineCount());
    else if (view) instance.restoreViewState(view);
  }, [text, followTail]);

  return <div className="mission-control-monaco" ref={container} />;
}
