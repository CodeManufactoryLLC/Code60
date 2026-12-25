import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultTextStyles,
  fontFamily,
  parseTextStyles,
  resolveText,
  STARTUP_FONT_LIMIT_MS,
  startupFontsLoaded,
  textStyleProperties,
} from "./typography.js";

describe("independent card titles", () => {
  it("does not inherit saved or live page-title choices", () => {
    const styles = parseTextStyles(
      JSON.stringify({ pageTitles: { typeface: "georgia", size: 48, weight: 700, case: "upper" } }),
    );
    expect(resolveText(styles, "cardTitles")).toEqual(resolveText(defaultTextStyles, "cardTitles"));
    const page = resolveText(styles, "pageTitles");
    styles.cardTitles = { typeface: "ibm-plex-sans", size: 32, weight: 300, case: "lower" };
    const restored = parseTextStyles(JSON.stringify(styles));
    expect(restored).toEqual(styles);
    expect(resolveText(restored, "pageTitles")).toEqual(page);
    expect(textStyleProperties(restored)).toMatchObject({
      "--card-font": fontFamily("ibm-plex-sans"),
      "--card-size": "32px",
      "--card-weight": "300",
      "--card-case": "lowercase",
      "--title-size": "48px",
      "--title-weight": "700",
      "--title-case": "uppercase",
    });
    restored.cardTitles = {};
    expect(resolveText(restored, "cardTitles")).toEqual(
      resolveText(defaultTextStyles, "cardTitles"),
    );
    expect(resolveText(restored, "pageTitles")).toEqual(page);
  });
});

describe("readable body defaults", () => {
  it("reserves the previous title space without resetting explicitly saved sizes or weights", () => {
    expect(textStyleProperties(defaultTextStyles)).toMatchObject({
      "--title-size": "16px",
      "--page-title-space-size": "64px",
      "--human-weight": "400",
    });
    for (const size of [8, 16, 32, 64]) {
      const styles = parseTextStyles(
        JSON.stringify({ pageTitles: { size }, humanMessages: { weight: 600 } }),
      );
      expect(textStyleProperties(styles)).toMatchObject({
        "--title-size": `${size}px`,
        "--page-title-space-size": `${size}px`,
        "--human-weight": "600",
      });
    }
  });
  it.each(["ibm-plex-sans", "ibm-plex-serif"] as const)(
    "restores Light for %s, including the 48pt page-title size",
    (typeface) => {
      const styles = parseTextStyles(
        JSON.stringify({
          pageTitles: { typeface, size: 64, weight: 300 },
          normalText: { typeface, weight: 300 },
        }),
      );
      expect(resolveText(styles, "pageTitles")).toMatchObject({
        family: fontFamily(typeface),
        size: 64,
        weight: 300,
      });
      expect(textStyleProperties(styles)).toMatchObject({
        "--title-size": "64px",
        "--title-weight": "300",
        "--text-weight": "300",
      });
      expect(parseTextStyles(JSON.stringify(styles))).toEqual(styles);
    },
  );
});

describe("startup fonts", () => {
  afterEach(() => vi.useRealTimers());
  it("waits for the first screen's Plex faces, even when one fails", async () => {
    const load = vi.fn((face: string) =>
      face.startsWith("600") ? Promise.reject(new Error("missing")) : Promise.resolve([]),
    );
    await startupFontsLoaded({ load });
    expect(load.mock.calls.map(([face]) => face)).toEqual([
      '400 1em "IBM Plex Sans"',
      '600 1em "IBM Plex Sans"',
    ]);
  });
  it("goes ahead without them once the limit passes", async () => {
    vi.useFakeTimers();
    let settled = false;
    const loaded = startupFontsLoaded({ load: () => new Promise(() => {}) }).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(STARTUP_FONT_LIMIT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await loaded;
    expect(settled).toBe(true);
  });
});
