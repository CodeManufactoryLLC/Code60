// Runs in the page head, before its first paint, so a saved Dark theme never shows a light frame.
// The module bundle loads after this paints; main.tsx then applies the rest of the saved
// appearance and the hooks in app-preferences.ts own it. Keep in step with parseTheme and
// resolvedColorScheme in appearance.ts (src/renderer/appearance.test.ts checks this).
(() => {
  const root = document.documentElement;
  let theme = "system";
  try {
    const saved = localStorage.getItem("code60.theme");
    if (saved === "paper") theme = "light";
    else if (saved === "light" || saved === "dark") theme = saved;
  } catch {}
  const systemDark = matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = theme;
  root.dataset.colorScheme =
    theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";
  root.classList.add("carbon-app");
})();
