import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/basic-languages/monaco.contribution.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
// Monaco ships its codicon stylesheet as an opt-in feature. Without it every Monaco icon
// (diff gutter +/-, find widget) falls back to the editor font and renders as an empty box.
import "monaco-editor/features/codicon/register.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import { useLayoutEffect } from "react";
import { useCssColors } from "./table-appearance.js";

// Vite emits a local worker: previews never depend on a CDN or language server.
self.MonacoEnvironment = {
  getWorker: (_moduleId, label) => (label === "json" ? new JsonWorker() : new EditorWorker()),
};

export { monaco };
export function useMonacoTheme() {
  const color = useCssColors();
  // Before paint and before any editor is built, so Dark Mode never shows the light theme.
  useLayoutEffect(() => {
    const dark = document.documentElement.dataset.colorScheme === "dark";
    const forced = matchMedia("(forced-colors: active)").matches;
    // Monaco requires hex colors; the shared CSS resolver returns concrete RGB values.
    const hex = (name: string) =>
      `#${(color(name).match(/\d+/g) ?? [])
        .slice(0, 3)
        .map((channel) => Number(channel).toString(16).padStart(2, "0"))
        .join("")}`;
    monaco.editor.defineTheme("code60-preview", {
      base: forced ? (dark ? "hc-black" : "hc-light") : dark ? "vs-dark" : "vs",
      inherit: true,
      // Monaco's stock colors fall under 4.5:1 on the tinted editor surface: default text
      // follows the app, and comments, numbers, types and one bracket color are darkened
      // (light) or lightened (dark).
      rules: forced
        ? []
        : dark
          ? [
              { token: "", foreground: hex("--text").slice(1) },
              { token: "comment", foreground: "7aa869" },
            ]
          : [
              { token: "", foreground: hex("--text").slice(1) },
              { token: "number", foreground: "087650" },
              { token: "type", foreground: "007070" },
            ],
      colors: {
        ...(forced || dark ? {} : { "editorBracketHighlight.foreground2": "#0b7a0b" }),
        "editor.background": hex("--chat-neutral"),
        "editor.foreground": hex("--text"),
        "editorGutter.background": hex("--chat-neutral"),
        "editorLineNumber.foreground": hex("--muted"),
        "editorLineNumber.activeForeground": hex("--text"),
        "editor.lineHighlightBackground": hex("--chat-neutral"),
        "editor.selectionBackground": hex("--accent-bg"),
        "editor.inactiveSelectionBackground": hex("--accent-bg"),
        "editorWidget.background": hex("--chat-neutral"),
        "editorWidget.foreground": hex("--text"),
        "editorWidget.border": hex("--border"),
        "input.background": hex("--field-fill"),
        "input.foreground": hex("--text"),
        "input.border": hex("--border"),
        "toolbar.hoverBackground": "#00000000",
        "toolbar.hoverOutline": "#00000000",
        "toolbar.activeBackground": "#00000000",
        "inputOption.hoverBackground": "#00000000",
        "inputOption.activeBackground": "#00000000",
        "inputOption.activeBorder": "#00000000",
        "inputOption.activeForeground": hex("--accent"),
        "scrollbarSlider.background": hex("--scrollbar-thumb"),
        "scrollbarSlider.hoverBackground": hex("--scrollbar-thumb-hover"),
        "scrollbarSlider.activeBackground": hex("--scrollbar-thumb-hover"),
      },
    });
    monaco.editor.setTheme("code60-preview");
  }, [color]);
}
export function fileLanguage(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  const extension = name.includes(".") ? `.${name.split(".").at(-1)}` : "";
  const language =
    monaco.languages
      .getLanguages()
      .find(
        (language) =>
          language.filenames?.includes(name) ||
          (!!extension && language.extensions?.includes(extension)),
      )?.id ?? "plaintext";
  return language;
}
