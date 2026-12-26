import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApplicationClient, Snapshot } from "../bridge/index.js";
import type { Theme } from "./appearance.js";
import { Splash } from "./splash.js";

afterEach(() => vi.unstubAllGlobals());

function render(
  changes: Partial<Snapshot> = {},
  ready = true,
  error = "",
  theme: Theme = "light",
  busy = false,
) {
  const snapshot = {
    agents: ["fake"],
    agentSetup: { complete: true },
    orchestration: { provider: "fake" },
    database: "/projects.sqlite",
    knownProjects: [
      { id: "stored-recent", path: "/projects/recent", openedAt: "2026-11-11T10:00:00Z" },
    ],
    active: false,
    ...changes,
  } as Snapshot;
  return renderToStaticMarkup(
    <Splash
      api={{} as ApplicationClient}
      snapshot={snapshot}
      ready={ready}
      busy={busy}
      error={error}
      theme={theme}
      onThemeChange={() => {}}
      onEnter={() => {}}
      onConnectDatabase={() => {}}
      onOpenWebServer={() => {}}
    />,
  );
}

describe("splash entry", () => {
  it("shows Start beneath the wordmark without a project selector", () => {
    const html = render();
    expect(html).toContain('class="splash-brand');
    expect(html).not.toContain('class="splash-projects');
    expect(html).not.toContain("Recent projects");
    expect(html).not.toContain("/projects/recent");
    expect(html).toContain(">Start</button>");
    expect(html).not.toContain("Clear history");
    expect(html).not.toContain("Open Folder");
    expect(html).not.toContain("Continue recent?");
    expect(html).not.toContain(">Yes<");
    expect(html).not.toContain(">No<");
  });

  it("shows the engine throughout, and says Loading only until it is ready", () => {
    expect(render({}, false)).toContain('class="piston-loader"');
    expect(render({}, false)).toMatch(/<\/svg><p[^>]*role="status">Loading<\/p><h1/);
    expect(render()).toContain('class="piston-loader"');
    expect(render()).not.toContain(">Loading<");
  });

  it("does not expose Start until initial loading finishes", () => {
    expect(render({}, false)).not.toContain('class="splash-enter');
    expect(render({}, false)).not.toContain("Color theme");
    expect(render({}, false)).not.toContain('aria-label="Splash background"');
  });

  it("keeps Light/Dark controls without a photo or background selector", () => {
    const html = render();
    expect(html).toContain('data-theme="light');
    expect(html).toContain("splash-overlay");
    expect(html).not.toContain("data-background");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('aria-label="Splash background"');
    expect(html).not.toContain("splash-background-dot");
    expect(html).not.toContain("splash-background-picker");
    expect(html).not.toContain("splash-background-status");
    expect(html).toContain('aria-label="Color theme"');
    expect(html).toContain('aria-label="Light mode" aria-pressed="true"');
    expect(html).toContain('aria-label="Dark mode" aria-pressed="false"');
    const dark = render({}, true, "", "dark");
    expect(dark).toContain('data-theme="dark"');
    expect(dark).toContain('aria-label="Light mode" aria-pressed="false"');
    expect(dark).toContain('aria-label="Dark mode" aria-pressed="true"');
  });

  it("keeps System appearance until the user explicitly selects Light or Dark", () => {
    expect(render({}, true, "", "system")).toContain('data-theme="system"');
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    expect(render({}, true, "", "system")).toContain('aria-label="Dark mode" aria-pressed="true"');
  });

  it("shows only the wordmark and its action, with no subtitle", () => {
    const html = render();
    expect(html).toContain('class="splash-lockup');
    expect(html).not.toContain("splash-subtitle");
    expect(html).not.toContain("aria-describedby");
  });

  it("ignores all legacy background preferences without reading or writing storage", () => {
    const getItem = vi.fn();
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { getItem, setItem });
    for (const saved of [
      null,
      "watercolor",
      "circuit-blue",
      "finish-line",
      "racing-lights",
      "sunset",
      "neon",
      "https://example.com/image.jpeg",
    ]) {
      getItem.mockReturnValue(saved);
      const html = render();
      expect(html).toContain('data-theme="light"');
      expect(html).not.toContain("data-background");
      expect(html).not.toContain('aria-label="Splash background"');
      expect(html).not.toContain("Background changed");
    }
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it("keeps the drag strip separate and paints the theme control above the content", () => {
    const html = render();
    const contentEnd = html.indexOf('class="splash-enter"');
    const dragStrip = html.indexOf('class="window-drag-strip" aria-hidden="true"');
    expect(dragStrip).toBeGreaterThan(contentEnd);
    expect(html.indexOf('class="button-group splash-theme-toggle"')).toBeGreaterThan(dragStrip);
  });

  it("keeps the setup gate instead of exposing project controls", () => {
    const html = render({
      agentSetup: { complete: false } as NonNullable<Snapshot["agentSetup"]>,
    });
    expect(html).toContain("Set up agents");
    expect(html).not.toContain("Recent projects");
    expect(html).not.toContain(">Start<");
    expect(html).toContain(">Remote Access (Beta)</button>");
    // The one action that starts the app comes first; Remote Access is a quiet route below it.
    expect(html.indexOf(">Set up agents<")).toBeLessThan(html.indexOf(">Remote Access (Beta)<"));
    expect(html).toMatch(/<button[^>]*class="splash-secondary[^"]*cds--btn--ghost/);
  });

  it("sets the full Code60 name as one text wordmark", () => {
    expect(render()).toContain('class="wordmark splash-title">Code60</h1>');
  });

  it("preserves the database warning and permits entry without a database", () => {
    const html = render({ database: null });
    expect(html).toContain("Database connection required");
    expect(html).toContain("Open database…");
    expect(html).toContain("New database…");
    expect(html).not.toContain("/projects/recent");
    expect(html.match(/<button[^>]*class="splash-enter[^"]*"[^>]*>/)?.[0]).not.toContain(
      "disabled",
    );
  });

  it("retains errors and allows Start while runs are active", () => {
    const html = render({ active: true }, true, "Connection unavailable");
    expect(html).toMatch(/role="alert"[\s\S]*Connection unavailable/);
    expect(html).not.toContain("Finish or stop all runs before switching projects.");
    expect(html.match(/<button[^>]*class="splash-enter[^"]*"[^>]*>/)?.[0]).not.toContain(
      "disabled",
    );
  });

  it("disables Start during an in-flight operation", () => {
    const html = render({ active: true }, true, "", "light", true);
    expect(html.match(/<button[^>]*class="splash-enter[^"]*"[^>]*>/)?.[0]).toContain("disabled");
  });
});
