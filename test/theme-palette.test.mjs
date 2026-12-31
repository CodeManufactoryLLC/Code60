import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileString } from "sass";
import { describe, expect, it } from "vitest";
import { palettes } from "../src/renderer/appearance.js";

const css = readFileSync(new URL("../src/renderer/styles/tokens.css", import.meta.url), "utf8");
const rules = [...css.matchAll(/:root([^{]*)\{([^}]+)\}/g)];
const backgrounds = [
  "--bg",
  "--sidebar-background",
  "--content-background",
  "--composer-bg",
  "--composer-focus-bg",
  "--surface",
  "--surface-hover",
  "--row-alt",
  "--code",
  "--chat-bg",
  "--field-fill",
  "--group-fill",
  "--surface-band",
  "--accent-bg",
  "--hover-bg",
  "--agent-bubble",
];

function palette(scheme) {
  const tokens = new Map();
  for (const [, selector, body] of rules) {
    if (selector.trim() !== "" && selector.trim() !== `[data-color-scheme="${scheme}"]`) continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g))
      tokens.set(name, value.trim());
  }
  const color = (name, seen = []) => {
    if (seen.includes(name)) throw new Error(`Cyclic token ${name}`);
    const value = tokens.get(name);
    const reference = value?.match(/^var\((--[\w-]+)\)$/);
    if (reference) return color(reference[1], [...seen, name]);
    if (!/^#[\da-f]{6}$/i.test(value ?? "")) throw new Error(`Invalid color ${name}: ${value}`);
    return value.toLowerCase();
  };
  return color;
}

function channels(hex) {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
}

function luminance(hex) {
  const [r, g, b] = channels(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (values[1] + 0.05) / (values[0] + 0.05);
}

function whiteOver(surface, opacity) {
  const rgb = channels(surface).map((channel) =>
    Math.round(channel * (1 - opacity) + 255 * opacity),
  );
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

describe("application palette", () => {
  it("uses flat pale verdigris and charcoal canvases with separate ink panel edges", () => {
    for (const [scheme, bg, surface, text, edge, primary] of [
      ["light", "#f3f9f8", "#ffffff", "#111111", "#111111", "#27706c"],
      ["dark", "#111111", "#202020", "#f7f7f2", "#727272", "#27706c"],
    ]) {
      const color = palette(scheme);
      expect(color("--bg")).toBe(bg);
      expect(color("--workspace-background")).toBe(bg);
      expect(color("--sidebar-background")).toBe(scheme === "light" ? "#f3f9f8" : bg);
      expect(color("--surface")).toBe(surface);
      expect(color("--content-background")).toBe(scheme === "light" ? "#ffffff" : surface);
      expect(color("--composer-bg")).toBe(scheme === "light" ? "#ffffff" : "#161616");
      expect(color("--composer-focus-bg")).toBe(scheme === "light" ? "#ffffff" : "#202020");
      expect(color("--text")).toBe(text);
      expect(color("--border")).toBe(edge);
      expect(color("--control-border")).toBe(scheme === "dark" ? "#aaaaaa" : edge);
      expect(color("--primary")).toBe(primary);
      if (scheme === "light") {
        expect(color("--card-header-fill")).toBe("#27706c");
        expect(color("--card-header-text")).toBe("#ffffff");
        expect(color("--card-header-muted")).toBe("#e5f1f0");
      }
      for (const token of ["--chat-neutral", "--row-alt"])
        expect(color(token), token).toBe(surface);
    }
    expect(
      rules.filter(([, selector]) => selector.trim() === '[data-color-scheme="dark"]'),
    ).toHaveLength(1);
    expect(css).not.toContain('[data-theme="dark"]');
    expect(css).not.toContain("gradient(");
  });

  it("gives dark mode deep plum header bands, ink frames and near-black reading planes", () => {
    const color = palette("dark");
    expect(color("--card-header-fill")).toBe("#2f1d37");
    expect(color("--card-header-text")).toBe("#f0e9f2");
    expect(color("--panel-border")).toBe("#050505");
    expect(color("--shadow-color")).toBe("#050505");
    expect(color("--field-fill")).toBe("#161616");
    expect(color("--hover-bg")).not.toBe(color("--accent-bg"));
    for (const token of ["--bg", "--surface", "--group-fill", "--code", "--field-fill"]) {
      const [r, g, b] = channels(color(token));
      expect(r, token).toBe(g);
      expect(g, token).toBe(b);
    }
    expect(css).toContain("--danger: #9b3a35");
    expect(css).toContain("--danger: #dfa69b");
  });

  it("keeps human messages distinct and primary labels legible in both schemes", () => {
    expect(palette("light")("--user-bubble")).toBe("#d4eeec");
    expect(palette("dark")("--user-bubble")).toBe("#35263e");
    for (const scheme of ["light", "dark"]) {
      const color = palette(scheme);
      expect(color("--agent-bubble")).not.toBe(color("--user-bubble"));
      expect(color("--agent-bubble")).not.toBe(color("--chat-neutral"));
    }
    expect(palette("light")("--primary-text")).toBe("#ffffff");
    expect(palette("dark")("--primary-text")).toBe("#ffffff");
  });

  for (const scheme of ["light", "dark"]) {
    it(`keeps text at 4.5:1 and control edges at 3:1 across ${scheme} reading surfaces`, () => {
      const color = palette(scheme);
      const textRatios = [];
      const edgeRatios = [];
      for (const background of backgrounds) {
        for (const foreground of ["--text", "--muted", "--control-border", "--group-border"]) {
          const ratio = contrast(color(foreground), color(background));
          expect(ratio, `${foreground} on ${background}`).toBeGreaterThanOrEqual(
            foreground.endsWith("border") ? 3 : 4.5,
          );
          (foreground.endsWith("border") ? edgeRatios : textRatios).push(ratio);
        }
      }
      for (const [foreground, background] of [
        ["--card-header-text", "--card-header-fill"],
        ["--card-header-muted", "--card-header-fill"],
        ["--primary-text", "--primary"],
        ["--human-text", "--chat-bg"],
        ["--on-user-bubble", "--user-bubble"],
        ["--on-agent-bubble", "--agent-bubble"],
        ["--primary-text", "--primary-hover"],
        ["--on-destructive", "--destructive"],
        ["--on-destructive", "--destructive-hover"],
        ["--project-stop-color", "--surface-band"],
        ["--on-destructive", "--project-stop-color"],
      ]) {
        const ratio = contrast(color(foreground), color(background));
        expect(ratio, `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
        textRatios.push(ratio);
      }
      for (const background of backgrounds)
        expect(
          contrast(color("--focus-line"), color(background)),
          `focus on ${background}`,
        ).toBeGreaterThanOrEqual(3);
      console.info(
        `${scheme}: minimum text ${Math.min(...textRatios).toFixed(2)}:1, control edge ${Math.min(...edgeRatios).toFixed(2)}:1`,
      );
    });
  }
});

// The running app paints Carbon's themes with the overrides in application.scss, not the root
// palette above. These checks read those overrides: a floor (WCAG) and a ceiling against
// halation, for light text on dark fills (at most 15:1 and APCA Lc 90, never pure white).
const application = readFileSync(
  new URL("../src/renderer/carbon/application.scss", import.meta.url),
  "utf8",
);
const accessibility = readFileSync(
  new URL("../src/renderer/styles/accessibility.css", import.meta.url),
  "utf8",
);

/** The first `name: #hex` declaration at or after `marker` in `source`. */
function declared(source, marker, name) {
  const at = source.indexOf(marker);
  if (at < 0) throw new Error(`Missing ${marker}`);
  const match = source.slice(at).match(new RegExp(`${name}:\\s*(#[\\da-f]{6})\\b`, "i"));
  if (!match) throw new Error(`Missing ${name} after ${marker}`);
  return match[1].toLowerCase();
}

/** APCA 0.0.98G lightness contrast, as an absolute Lc value. */
function lightnessContrast(text, background) {
  const y = (hex) => {
    const [r, g, b] = channels(hex).map((channel) => (channel / 255) ** 2.4);
    const value = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
    // biome-ignore lint/suspicious/noApproximativeNumericConstant: APCA's own exponent, not the square root of two
    return value > 0.022 ? value : value + (0.022 - value) ** 1.414;
  };
  const [yt, yb] = [y(text), y(background)];
  if (Math.abs(yb - yt) < 0.0005) return 0;
  const signal = yb > yt ? (yb ** 0.56 - yt ** 0.57) * 1.14 : (yb ** 0.65 - yt ** 0.62) * 1.14;
  return Math.abs(signal) < 0.1 ? 0 : (Math.abs(signal) - 0.027) * 100;
}

const lightScheme = ".carbon-app[data-color-scheme='light'] {\n      --cds-layer-01";
const darkScheme = ".carbon-app[data-color-scheme='dark'] {\n      --cds-text-primary";
const painted = {
  light: {
    // Carbon White, the sidebar and sidecar strip, and the hover fill on them.
    surfaces: [
      "#ffffff",
      declared(application, ".carbon-app {", "--code60-sidebar-surface"),
      declared(application, ".carbon-app {", "--code60-sidecar-strip-surface"),
      "#e8e8e8",
    ],
    text: declared(
      application,
      "@media (forced-colors: none) {\n    .carbon-app {",
      "--cds-text-primary",
    ),
    secondary: declared(
      application,
      "@media (forced-colors: none) {\n    .carbon-app {",
      "--cds-text-secondary",
    ),
    placeholder: declared(application, lightScheme, "--cds-text-placeholder"),
    onColor: declared(application, lightScheme, "--cds-text-on-color"),
    focus: declared(accessibility, ":root {\n    --code60-focus", "--code60-focus"),
    // Fills that carry light labels: the default accent, its pressed shade and the inverse fills.
    fills: [
      "#525252",
      "#454545",
      declared(application, lightScheme, "--cds-background-inverse"),
      declared(application, lightScheme, "--cds-button-secondary"),
      declared(application, lightScheme, "--cds-layer-selected-inverse"),
    ],
    lightLabels: [declared(application, lightScheme, "--cds-text-inverse")],
  },
  dark: {
    // Carbon Gray 100: page, the sidebar, layer 01 and layer 02.
    surfaces: [
      "#161616",
      declared(application, "@include theme.theme(themes.$g100);", "--code60-sidebar-surface"),
      "#262626",
      "#393939",
    ],
    text: declared(application, darkScheme, "--cds-text-primary"),
    secondary: declared(application, darkScheme, "--cds-text-secondary"),
    placeholder: declared(application, darkScheme, "--cds-text-placeholder"),
    onColor: declared(application, darkScheme, "--cds-text-on-color"),
    focus: declared(accessibility, ':root[data-color-scheme="dark"] {', "--code60-focus"),
    fills: ["#525252", "#454545"],
    lightLabels: [
      declared(application, darkScheme, "--cds-button-tertiary"),
      declared(application, "[data-color-scheme='dark'] .wordmark", "color"),
    ],
  },
};

describe("painted palette", () => {
  for (const scheme of ["light", "dark"]) {
    const colors = painted[scheme];
    it(`keeps ${scheme} text, placeholders and the focus line above their floors`, () => {
      for (const surface of colors.surfaces) {
        for (const name of ["text", "secondary", "placeholder"])
          expect(contrast(colors[name], surface), `${name} on ${surface}`).toBeGreaterThanOrEqual(
            4.5,
          );
        expect(contrast(colors.focus, surface), `focus on ${surface}`).toBeGreaterThanOrEqual(3);
      }
      for (const fill of colors.fills)
        expect(contrast(colors.onColor, fill), `label on ${fill}`).toBeGreaterThanOrEqual(4.5);
    });

    it(`keeps ${scheme} light-on-dark text under the halation ceiling`, () => {
      const pairs = [
        ...colors.fills.flatMap((fill) => [[colors.onColor, fill]]),
        ...(scheme === "light"
          ? colors.lightLabels.flatMap((label) => colors.fills.map((fill) => [label, fill]))
          : [colors.text, colors.secondary, colors.placeholder, ...colors.lightLabels].flatMap(
              (label) => colors.surfaces.map((surface) => [label, surface]),
            )),
      ];
      for (const [label, fill] of pairs) {
        expect(label, `label on ${fill}`).not.toBe("#ffffff");
        expect(contrast(label, fill), `${label} on ${fill}`).toBeLessThanOrEqual(15);
        expect(lightnessContrast(label, fill), `${label} on ${fill} (Lc)`).toBeLessThanOrEqual(90);
      }
    });
  }
});

describe("selectable Carbon palettes", () => {
  const { css } = compileString("@use 'palettes'; @include palettes.themes;", {
    loadPaths: [fileURLToPath(new URL("../src/renderer/carbon", import.meta.url))],
  });
  for (const mode of ["light", "dark"]) {
    for (const { id } of palettes[mode].filter((entry) => entry.id !== "code60")) {
      it(`keeps ${id} ${mode} text and control edges readable across surfaces`, () => {
        const selector = `[data-palette=${id}][data-color-scheme=${mode}]`;
        const block = css.slice(css.indexOf(selector)).split("}")[0];
        const color = (name) => declared(block, selector, `--${name}`);
        // Resting icons are translucent. Hover and selection put a white overlay behind the icon.
        const bar = color("code60-activity-bar-surface");
        expect(contrast(whiteOver(bar, 0.85), bar), "resting icon").toBeGreaterThanOrEqual(4.5);
        expect(contrast("#ffffff", whiteOver(bar, 0.14)), "hover icon").toBeGreaterThanOrEqual(4.5);
        expect(contrast("#ffffff", whiteOver(bar, 0.22)), "selected icon").toBeGreaterThanOrEqual(
          4.5,
        );
        for (const role of [
          "cds-background",
          "cds-layer-01",
          "cds-layer-02",
          "cds-field-01",
          "cds-background-hover",
          "cds-background-selected",
          "cds-background-active",
          "code60-sidebar-surface",
          "code60-tab-strip-surface",
          "code60-sidecar-strip-surface",
          "cds-chat-bubble-user",
          "composer-bg",
          "code",
        ]) {
          const surface = color(role);
          for (const name of ["cds-text-primary", "cds-text-secondary", "cds-text-placeholder"]) {
            const ratio = contrast(color(name), surface);
            expect(ratio, `${name} on ${role}`).toBeGreaterThanOrEqual(4.5);
            if (mode === "dark") {
              expect(ratio).toBeLessThanOrEqual(15);
              expect(lightnessContrast(color(name), surface)).toBeLessThanOrEqual(90);
            }
          }
          expect(contrast(color("cds-border-strong-01"), surface), role).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }
});

// The spotlight on a working label (carbon/_spotlight.scss): a band that crosses the text while
// the rest keeps its own color. The band is stronger than the text in light and lighter in dark,
// so the text is readable inside it and outside it, and it stays under the dark ceiling.
const campaigns = readFileSync(
  new URL("../src/renderer/carbon/campaigns.scss", import.meta.url),
  "utf8",
);

describe("spotlight band", () => {
  const bands = {
    light: declared(application, ".carbon-app {", "--code60-spotlight-band"),
    lightEdge: declared(application, ".carbon-app {", "--code60-spotlight-edge"),
    dark: declared(
      application,
      "&[data-color-scheme='dark'] { --code60-spotlight-band",
      "--code60-spotlight-band",
    ),
    darkEdge: declared(
      application,
      "&[data-color-scheme='dark'] { --code60-spotlight-edge",
      "--code60-spotlight-edge",
    ),
  };

  it("uses a high-contrast neutral band on every light surface", () => {
    const { surfaces, text, secondary } = painted.light;
    for (const surface of surfaces) {
      for (const label of [text, secondary]) {
        expect(contrast(label, surface), `${label} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(bands.light, surface), `band on ${surface}`).toBeGreaterThanOrEqual(15);
    }
    expect(contrast(bands.light, bands.lightEdge), "band against its edges").toBeGreaterThanOrEqual(
      10,
    );
  });

  it("uses a high-contrast neutral band on every dark surface, under the halation ceiling", () => {
    const { surfaces } = painted.dark;
    expect(bands.dark).not.toBe("#ffffff");
    for (const surface of surfaces) {
      expect(contrast(bands.dark, surface), `band on ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(bands.dark, surface), `band on ${surface}`).toBeLessThanOrEqual(15);
      expect(lightnessContrast(bands.dark, surface), `band on ${surface} (Lc)`).toBeLessThanOrEqual(
        90,
      );
    }
    expect(contrast(bands.dark, bands.darkEdge), "band against its edges").toBeGreaterThanOrEqual(
      3,
    );
  });

  it("uses each theme's spotlight and text colors on campaign headings", () => {
    expect(campaigns).not.toContain("--code60-spotlight-");
    for (const scheme of ["light", "dark"]) {
      const { surfaces, text } = painted[scheme];
      for (const surface of surfaces) {
        expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(bands[scheme], surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
