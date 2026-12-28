import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// Static rendering runs no effects, so the test runs the drawing effect itself.
const react = vi.hoisted(() => ({
  svg: null as unknown,
  effect: undefined as (() => undefined | (() => void)) | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useRef: () => ({ current: react.svg }),
    useLayoutEffect: (effect: () => undefined | (() => void)) => {
      react.effect = effect;
    },
  };
});
const { PistonLoader, PistonLoading } = await import("./piston-loader.js");

/** The parts of the rendered drawing, by class, recording what is set on them. */
function fakeSvg(markup: string) {
  const parts = new Map<string, { attributes: Record<string, string>; flash: string }[]>();
  for (const [, name] of markup.matchAll(/class="(piston-loader-[\w-]+)"/g)) {
    const part = { attributes: {} as Record<string, string>, flash: "" };
    parts.set(name ?? "", [
      ...(parts.get(name ?? "") ?? []),
      Object.assign(part, {
        setAttribute: (key: string, value: string) => {
          part.attributes[key] = value;
        },
        style: {
          setProperty: (_: string, value: string) => {
            part.flash = value;
          },
        },
      }),
    ]);
  }
  return {
    all: (name: string) => parts.get(`piston-loader-${name}`) ?? [],
    querySelectorAll: (selector: string) => parts.get(selector.slice(1)) ?? [],
  };
}

function draw(still: boolean) {
  react.svg = null;
  const svg = fakeSvg(renderToStaticMarkup(<PistonLoader />));
  expect(react.effect?.()).toBeUndefined();
  react.svg = svg;
  const cancel = vi.fn();
  const request = vi.fn(() => 7);
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: still, addEventListener() {}, removeEventListener() {} }),
  });
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", cancel);
  renderToStaticMarkup(<PistonLoader />);
  return { svg, request, cancel, stop: react.effect?.() };
}

afterEach(() => vi.unstubAllGlobals());

describe("the piston loader", () => {
  it("is decorative, and names what is loading beside it", () => {
    const markup = renderToStaticMarkup(<PistonLoading label="Searching…" />);
    expect(markup).toMatch(
      /^<div class="piston-loading" role="status"><svg[^>]*aria-hidden="true"/,
    );
    expect(markup).toContain("<span>Searching…</span>");
  });

  it("keeps the shading and mask of two loaders on one page apart", () => {
    const markup = renderToStaticMarkup(
      <>
        <PistonLoader />
        <PistonLoader />
      </>,
    );
    const ids = [...markup.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    for (const [, id] of markup.matchAll(/url\(#([^)]+)\)/g)) expect(ids).toContain(id);
  });

  it("places every part before the first paint, and stops with the page", () => {
    const { svg, request, cancel, stop } = draw(false);
    expect(svg.all("rod").every((part) => part.attributes.d && part.attributes.transform)).toBe(
      true,
    );
    // What hides the waves behind a rod or a piston moves with it.
    svg.all("rod-hole").forEach((hole, index) => {
      expect(hole.attributes).toEqual(svg.all("rod")[index]?.attributes);
    });
    expect(svg.all("head-hole").map((part) => part.attributes.transform)).toEqual(
      svg.all("head").map((part) => part.attributes.transform),
    );
    expect(svg.all("head").every((part) => /^[\d.]+%$/.test(part.flash))).toBe(true);
    expect(svg.all("wave").some((part) => Number(part.attributes.opacity) > 0)).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    stop?.();
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it("shows no waves and asks for no frames while it holds still", () => {
    const { svg, request } = draw(true);
    expect(svg.all("cylinder").every((part) => part.attributes.opacity === "1.000")).toBe(true);
    expect(svg.all("wave").every((part) => part.attributes.opacity === "0")).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("draws the wheel as a solid hub inside a gap, then a rim of eight teeth", () => {
    const markup = renderToStaticMarkup(<PistonLoader />);
    const rim = markup.match(/class="piston-loader-rim" d="([^"]+)"/)?.[1] ?? "";
    const hub = Number(markup.match(/class="piston-loader-hub" r="([^"]+)"/)?.[1]);
    const box =
      markup
        .match(/viewBox="([^"]+)"/)?.[1]
        ?.split(" ")
        .map(Number) ?? [];
    const room = (box[2] ?? 0) / 2;
    const radius = (x: string, y: string) => Math.hypot(Number(x), Number(y));
    const teeth = rim.match(/M[^Z]+Z/g) ?? [];
    expect(teeth).toHaveLength(8);
    for (const tooth of teeth) {
      // Each tooth: start on the outer edge, arc along it, step in, arc back along the inner edge.
      const points = [...tooth.matchAll(/(?:M|L|A[\d. ]+ \d \d \d )(-?[\d.]+) (-?[\d.]+)/g)];
      expect(points).toHaveLength(4);
      const [outerFrom, outerTo, innerFrom, innerTo] = points.map(([, x = "", y = ""]) =>
        radius(x, y),
      );
      expect(outerFrom).toBeCloseTo(outerTo ?? 0, 0);
      expect(innerFrom).toBeCloseTo(innerTo ?? 0, 0);
      expect(outerFrom).toBeLessThan(room);
      // The teeth have depth, and a gap keeps them off the hub.
      expect(innerFrom).toBeLessThan(outerFrom ?? 0);
      expect(hub).toBeGreaterThan(0);
      expect(hub).toBeLessThan(innerFrom ?? 0);
    }
  });
});
