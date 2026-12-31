// Runs in the page head, before its first paint, so a saved Dark theme never shows a light frame.
// The module bundle loads after this paints; main.tsx then applies the rest of the saved
// appearance and the hooks in app-preferences.ts own it. Keep in step with parseTheme and
// resolvedColorScheme in appearance.ts (test/startup-appearance.test.ts checks this).
// Any failure falls back to System, and the page still gets its carbon-app class.
(() => {
  const root = document.documentElement;
  try {
    let theme = "system";
    try {
      const saved = localStorage.getItem("code60.theme");
      if (saved === "paper") theme = "light";
      else if (saved === "light" || saved === "dark") theme = saved;
    } catch {}
    let systemDark = false;
    try {
      systemDark = matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      theme = "system";
    }
    root.dataset.theme = theme;
    root.dataset.colorScheme =
      theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";
    const palette = localStorage.getItem(`code60.palette.v1.${root.dataset.colorScheme}`);
    const exclusive = root.dataset.colorScheme === "dark" ? "midnight" : "sunday-times";
    const choices = [
      "dune",
      "fjord",
      "green-copper",
      "kiro",
      "nord",
      "solarized",
      "tokyo-night",
      "catppuccin",
      "gruvbox",
      "claude",
      "notion",
      "chatgpt",
      "opencode",
      "factory",
      exclusive,
    ];
    root.dataset.palette = choices.includes(palette) ? palette : "code60";
  } catch {
    // Without its attributes the page shows the light default until main.tsx applies the theme.
  } finally {
    root.classList.add("carbon-app");
  }
})();
