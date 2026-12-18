import { type RefObject, useEffect } from "react";

/**
 * The Factory page's liquid glass, after Apple's Liquid Glass. The look itself is CSS (the
 * `liquid-glass` mixin in specs.scss); this module adds what CSS cannot: a lens that bends what
 * lies behind each glass surface near its rounded edge, as thick glass would, and the point under
 * the pointer that a soft glow follows.
 *
 * The lens is an SVG displacement filter per surface size, used through `backdrop-filter`. Only
 * Chromium draws an SVG filter there, so other browsers keep the plain frosted glass. Each filter's
 * map is drawn on a canvas and handed over as a blob URL, which the page's CSP allows.
 */

const svgNamespace = "http://www.w3.org/2000/svg";

/** Every glass surface on the page: each spec card and each stage's title row. */
export const glassSelector = ".factory-line-spec, .factory-line-card .cds--cc--card-node__title";

/** The widest band along the edge that bends what lies behind it, in CSS pixels. */
const maxBezel = 18;
/** How far the bend reaches inward at the very edge, as a share of the band. */
const refraction = 0.7;
/** A surface still changing size (a stack opening) waits this long before its lens is redrawn. */
export const glassSettleMs = 120;
/** Thinner than this, as a closed stack's tucked cards are, a surface has no lens. */
const minSide = 16;

/** The band along a surface's edge that bends what lies behind it. */
export function lensBezel(width: number, height: number): number {
  return Math.min(maxBezel, Math.min(width, height) / 2.2);
}

/**
 * The displacement map of a rounded rectangle: red and green carry each pixel's horizontal and
 * vertical pull, 128 being none. Inside a band of `bezel` along the edge, each pixel looks inward
 * along the edge's normal, most at the edge and easing to nothing, as light through the rounded
 * rim of a thick pane would.
 */
export function lensMap(
  width: number,
  height: number,
  radius: number,
  bezel: number,
): Uint8ClampedArray<ArrayBuffer> {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cx = x + 0.5 - halfWidth;
      const cy = y + 0.5 - halfHeight;
      // How far the point lies past the straight part of each side, toward a corner.
      const qx = Math.abs(cx) - (halfWidth - radius);
      const qy = Math.abs(cy) - (halfHeight - radius);
      let nx = 0;
      let ny = 0;
      let depth: number;
      if (qx > 0 && qy > 0) {
        const length = Math.hypot(qx, qy);
        depth = radius - length;
        nx = (qx / length) * Math.sign(cx);
        ny = (qy / length) * Math.sign(cy);
      } else if (qx > qy) {
        depth = radius - qx;
        nx = Math.sign(cx);
      } else {
        depth = radius - qy;
        ny = Math.sign(cy);
      }
      const inward = Math.min(Math.max(depth / bezel, 0), 1);
      const pull = (1 - inward) ** 2;
      const at = (y * width + x) * 4;
      pixels[at] = Math.round(128 - nx * pull * 127);
      pixels[at + 1] = Math.round(128 - ny * pull * 127);
      pixels[at + 2] = 128;
      pixels[at + 3] = 255;
    }
  }
  return pixels;
}

/** What the glass needs from the browser; tests pass their own. */
export interface GlassEnvironment {
  document: Pick<Document, "createElementNS" | "body">;
  ResizeObserver: typeof ResizeObserver;
  MutationObserver: typeof MutationObserver;
  /** Whether surfaces get a lens: only Chromium draws one, and never with reduced transparency. */
  lens: boolean;
  /** A blob URL for a PNG of the given pixels. */
  image(width: number, height: number, pixels: Uint8ClampedArray<ArrayBuffer>): Promise<string>;
  revoke(url: string): void;
  /** The surface's corner radius in CSS pixels. */
  radius(element: HTMLElement): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

interface Lens {
  id: string;
  users: number;
  gone: boolean;
  url?: string;
  filter?: Element;
  ready: Promise<void>;
}

let lensCount = 0;

/**
 * Makes every glass surface under `root` bend what lies behind it and lets its glow follow the
 * pointer, for as long as the page shows. Surfaces that come, go or change size are followed.
 * Returns the function that takes it all away again.
 */
export function attachFactoryGlass(root: HTMLElement, environment: GlassEnvironment): () => void {
  const { document } = environment;
  const make = (name: string, attributes: Record<string, string>) => {
    const element = document.createElementNS(svgNamespace, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
  };
  const svg = make("svg", {
    "aria-hidden": "true",
    focusable: "false",
    width: "0",
    height: "0",
    style: "position: absolute; pointer-events: none",
  });
  document.body.append(svg);

  // One filter per surface size, shared by every surface of that size, and dropped with its last.
  const lenses = new Map<string, Lens>();
  const worn = new Map<HTMLElement, string>();
  const tracked = new Set<HTMLElement>();
  const waiting = new Map<HTMLElement, unknown>();
  let live = true;

  const create = (key: string, width: number, height: number, radius: number): Lens => {
    lensCount += 1;
    const bezel = lensBezel(width, height);
    const lens: Lens = { id: `factory-glass-${lensCount}`, users: 0, gone: false } as Lens;
    lens.ready = environment.image(width, height, lensMap(width, height, radius, bezel)).then(
      (url) => {
        if (lens.gone || !live) {
          environment.revoke(url);
          return;
        }
        lens.url = url;
        const size = { x: "0", y: "0", width: String(width), height: String(height) };
        const filter = make("filter", {
          id: lens.id,
          filterUnits: "userSpaceOnUse",
          "color-interpolation-filters": "sRGB",
          ...size,
        });
        const map = make("feImage", {
          href: url,
          ...size,
          preserveAspectRatio: "none",
          result: "map",
        });
        const bend = make("feDisplacementMap", {
          in: "SourceGraphic",
          in2: "map",
          scale: String(Math.round(bezel * refraction * 2)),
          xChannelSelector: "R",
          yChannelSelector: "G",
        });
        filter.append(map, bend);
        svg.append(filter);
        lens.filter = filter;
      },
      // A map the browser cannot draw leaves the surface plain frosted glass.
      () => undefined,
    );
    lenses.set(key, lens);
    return lens;
  };

  const release = (element: HTMLElement) => {
    const key = worn.get(element);
    if (key === undefined) return;
    worn.delete(element);
    element.style.removeProperty("--glass-lens");
    const lens = lenses.get(key);
    if (!lens) return;
    lens.users -= 1;
    if (lens.users > 0) return;
    lenses.delete(key);
    lens.gone = true;
    lens.filter?.remove();
    if (lens.url) environment.revoke(lens.url);
  };

  const wear = (element: HTMLElement) => {
    const width = Math.round(element.offsetWidth);
    const height = Math.round(element.offsetHeight);
    if (!live || !environment.lens || width < minSide || height < minSide) {
      release(element);
      return;
    }
    const radius = Math.min(Math.round(environment.radius(element)), Math.floor(height / 2));
    const key = `${width}x${height}r${radius}`;
    if (worn.get(element) === key) return;
    release(element);
    const lens = lenses.get(key) ?? create(key, width, height, radius);
    lens.users += 1;
    worn.set(element, key);
    void lens.ready.then(() => {
      if (worn.get(element) === key && lens.filter)
        element.style.setProperty("--glass-lens", `url(#${lens.id})`);
    });
  };

  // A surface changing size loses its lens at once, so no lens of the wrong size shows while a
  // stack opens, and gets one again when it settles.
  const changed = (element: HTMLElement) => {
    const size = `${Math.round(element.offsetWidth)}x${Math.round(element.offsetHeight)}r`;
    if (worn.get(element)?.startsWith(size)) return;
    release(element);
    const timer = waiting.get(element);
    if (timer !== undefined) environment.clearTimeout(timer);
    waiting.set(
      element,
      environment.setTimeout(() => {
        waiting.delete(element);
        wear(element);
      }, glassSettleMs),
    );
  };

  const sizes = new environment.ResizeObserver((entries) => {
    for (const entry of entries) changed(entry.target as HTMLElement);
  });

  const follow = () => {
    for (const element of [...tracked]) {
      if (root.contains(element)) continue;
      tracked.delete(element);
      sizes.unobserve(element);
      const timer = waiting.get(element);
      if (timer !== undefined) environment.clearTimeout(timer);
      waiting.delete(element);
      release(element);
    }
    for (const element of root.querySelectorAll<HTMLElement>(glassSelector)) {
      if (tracked.has(element)) continue;
      tracked.add(element);
      sizes.observe(element);
    }
  };
  const surfaces = new environment.MutationObserver(follow);
  surfaces.observe(root, { childList: true, subtree: true });
  follow();

  // The glow under the pointer, at the pointer's place on the surface it is over.
  const pointer = (event: PointerEvent) => {
    const target = event.target as Element | null;
    const surface = target?.closest?.<HTMLElement>(glassSelector);
    if (!surface) return;
    const box = surface.getBoundingClientRect();
    surface.style.setProperty("--glass-x", `${Math.round(event.clientX - box.left)}px`);
    surface.style.setProperty("--glass-y", `${Math.round(event.clientY - box.top)}px`);
  };
  root.addEventListener("pointermove", pointer);

  return () => {
    live = false;
    root.removeEventListener("pointermove", pointer);
    surfaces.disconnect();
    sizes.disconnect();
    for (const timer of waiting.values()) environment.clearTimeout(timer);
    waiting.clear();
    for (const element of tracked) {
      release(element);
      element.style.removeProperty("--glass-x");
      element.style.removeProperty("--glass-y");
    }
    tracked.clear();
    svg.remove();
  };
}

/** The browser's own pieces for the glass. */
function browserGlass(): GlassEnvironment {
  const reduced = window.matchMedia?.("(prefers-reduced-transparency: reduce)").matches ?? false;
  return {
    document,
    ResizeObserver: window.ResizeObserver,
    MutationObserver: window.MutationObserver,
    lens: /\bChrome\/\d/.test(navigator.userAgent) && !reduced,
    image: (width, height, pixels) =>
      new Promise((resolve, reject) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error("The browser has no 2D canvas."));
          return;
        }
        context.putImageData(new ImageData(pixels, width, height), 0, 0);
        canvas.toBlob((blob) =>
          blob
            ? resolve(URL.createObjectURL(blob))
            : reject(new Error("The browser could not draw the lens.")),
        );
      }),
    revoke: (url) => URL.revokeObjectURL(url),
    radius: (element) => Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0,
    setTimeout: (run, ms) => window.setTimeout(run, ms),
    clearTimeout: (timer) => window.clearTimeout(timer as number),
  };
}

/** Liquid glass on every glass surface inside the element `root` holds. */
export function useFactoryGlass(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = root.current;
    if (!element || typeof window === "undefined" || !window.ResizeObserver) return;
    return attachFactoryGlass(element, browserGlass());
  }, [root]);
}
