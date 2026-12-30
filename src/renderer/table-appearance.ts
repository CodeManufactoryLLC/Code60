import { useEffect, useMemo, useState } from "react";

/** Root attributes that carry colors and typefaces. */
const appearanceAttributes = [
  "data-theme",
  "data-color-scheme",
  "data-palette",
  "data-signals",
  "style",
];
// The window title bar writes its insets into the root style on every resize; they hold no colors.
const layoutProperty = /^--titlebar-/;

/** What the root element says about colors and typefaces, without its layout-only properties. */
export function appearanceSignature(root: Pick<Element, "getAttribute">): string {
  return appearanceAttributes
    .map((name) =>
      name === "style"
        ? (root.getAttribute(name) ?? "")
            .split(";")
            .map((declaration) => declaration.trim())
            .filter((declaration) => declaration && !layoutProperty.test(declaration))
            .join(";")
        : (root.getAttribute(name) ?? ""),
    )
    .join("\n");
}

/** Calls `changed` when the root's colors or typefaces may have changed, and on nothing else. */
export function observeAppearance(root: Element, changed: () => void): () => void {
  let last = appearanceSignature(root);
  const observer = new MutationObserver(() => {
    const next = appearanceSignature(root);
    if (next === last) return;
    last = next;
    changed();
  });
  observer.observe(root, { attributeFilter: appearanceAttributes });
  return () => observer.disconnect();
}

/** Monaco requires concrete color values rather than CSS token references. */
export function useCssColors(): (name: string) => string {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((value) => value + 1);
    // The typeface is a style property on the root element and may finish loading later.
    const stop = observeAppearance(document.documentElement, bump);
    const media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", bump);
    const forced = matchMedia("(forced-colors: active)");
    forced.addEventListener("change", bump);
    document.fonts.addEventListener("loadingdone", bump);
    return () => {
      stop();
      media.removeEventListener("change", bump);
      forced.removeEventListener("change", bump);
      document.fonts.removeEventListener("loadingdone", bump);
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version re-reads colors after a theme change.
  return useMemo(() => {
    const style = getComputedStyle(document.documentElement);
    const colors = new Map<string, string>();
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    return (name: string) => {
      const cached = colors.get(name);
      if (cached) return cached;
      let value = style.getPropertyValue(name).trim();
      if (matchMedia("(forced-colors: active)").matches)
        value = /bg|surface|row-alt|fill/.test(name)
          ? "Canvas"
          : /accent|primary|chart/.test(name)
            ? "Highlight"
            : "CanvasText";
      if (context) {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
        value = `rgb(${r}, ${g}, ${b})`;
      }
      colors.set(name, value);
      return value;
    };
  }, [version]);
}
