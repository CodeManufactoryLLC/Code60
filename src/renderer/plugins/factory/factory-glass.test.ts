import { describe, expect, it, vi } from "vitest";
import {
  attachFactoryGlass,
  type GlassEnvironment,
  glassSelector,
  glassSettleMs,
  lensBezel,
  lensMap,
} from "./factory-glass.js";

const pixel = (map: Uint8ClampedArray, width: number, x: number, y: number) => {
  const at = (y * width + x) * 4;
  return [map[at], map[at + 1], map[at + 2], map[at + 3]];
};

describe("the lens map", () => {
  it("leaves the middle alone and pulls inward along each edge, most at the edge", () => {
    const width = 100;
    const height = 60;
    const map = lensMap(width, height, 12, 18);
    expect(map).toHaveLength(width * height * 4);
    expect(pixel(map, width, 50, 30)).toEqual([128, 128, 128, 255]);
    // Left edge looks right, right edge looks left, top looks down, bottom looks up.
    expect(pixel(map, width, 0, 30)[0]).toBeGreaterThan(200);
    expect(pixel(map, width, 99, 30)[0]).toBeLessThan(56);
    expect(pixel(map, width, 50, 0)[1]).toBeGreaterThan(200);
    expect(pixel(map, width, 50, 59)[1]).toBeLessThan(56);
    // The pull eases off inward and is gone past the band.
    const edge = pixel(map, width, 0, 30)[0] ?? 0;
    const inside = pixel(map, width, 8, 30)[0] ?? 0;
    expect(inside).toBeLessThan(edge);
    expect(inside).toBeGreaterThan(128);
    expect(pixel(map, width, 20, 30)[0]).toBe(128);
  });

  it("pulls a rounded corner toward the middle on both axes", () => {
    const map = lensMap(100, 60, 12, 18);
    const [red, green] = pixel(map, 100, 2, 2);
    expect(red).toBeGreaterThan(160);
    expect(green).toBeGreaterThan(160);
  });

  it("keeps the band within the surface's smaller side", () => {
    expect(lensBezel(300, 200)).toBe(18);
    expect(lensBezel(200, 22)).toBe(10);
  });
});

class FakeNode {
  attributes = new Map<string, string>();
  children: FakeNode[] = [];
  parent: FakeNode | undefined;
  constructor(readonly name: string) {}
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  append(...nodes: FakeNode[]) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = undefined;
  }
}

class FakeSurface {
  properties = new Map<string, string>();
  style = {
    setProperty: (name: string, value: string) => this.properties.set(name, value),
    removeProperty: (name: string) => this.properties.delete(name),
  };
  constructor(
    public offsetWidth: number,
    public offsetHeight: number,
    readonly radius = 12,
  ) {}
  closest(selector: string) {
    return selector === glassSelector ? this : null;
  }
  getBoundingClientRect() {
    return { left: 100, top: 50 };
  }
}

function setup(options: { lens?: boolean; image?: GlassEnvironment["image"] } = {}) {
  const body = new FakeNode("body");
  let surfaces: FakeSurface[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const root = {
    contains: (node: FakeSurface) => surfaces.includes(node),
    querySelectorAll: (selector: string) => (selector === glassSelector ? surfaces : []),
    addEventListener: (name: string, run: (event: unknown) => void) => listeners.set(name, run),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  let resized: ((entries: { target: FakeSurface }[]) => void) | undefined;
  let mutated: (() => void) | undefined;
  const observed = new Set<FakeSurface>();
  const disconnected: string[] = [];
  class ResizeObserver {
    constructor(run: (entries: { target: FakeSurface }[]) => void) {
      resized = run;
    }
    observe(target: FakeSurface) {
      observed.add(target);
    }
    unobserve(target: FakeSurface) {
      observed.delete(target);
    }
    disconnect() {
      disconnected.push("sizes");
    }
  }
  class MutationObserver {
    constructor(run: () => void) {
      mutated = run;
    }
    observe() {}
    disconnect() {
      disconnected.push("surfaces");
    }
  }
  const timers = new Map<number, () => void>();
  let timerCount = 0;
  let imageCount = 0;
  const revoked: string[] = [];
  const environment = {
    document: {
      body,
      createElementNS: (_namespace: string, name: string) => new FakeNode(name),
    },
    ResizeObserver,
    MutationObserver,
    lens: options.lens ?? true,
    image:
      options.image ??
      vi.fn(async () => {
        imageCount += 1;
        return `blob:lens-${imageCount}`;
      }),
    revoke: (url: string) => revoked.push(url),
    radius: (element: FakeSurface) => element.radius,
    setTimeout: (run: () => void) => {
      timerCount += 1;
      timers.set(timerCount, run);
      return timerCount;
    },
    clearTimeout: (timer: number) => timers.delete(timer),
  } as unknown as GlassEnvironment;
  const settle = async () => {
    const due = [...timers.values()];
    timers.clear();
    for (const run of due) run();
    // The map, its filter and the surface each wait on the one before.
    for (let step = 0; step < 6; step++) await Promise.resolve();
  };
  const show = (...next: FakeSurface[]) => {
    surfaces = next;
    mutated?.();
    resized?.(next.filter((surface) => observed.has(surface)).map((target) => ({ target })));
  };
  const resize = (...changed: FakeSurface[]) => resized?.(changed.map((target) => ({ target })));
  const filters = () => (body.children[0]?.children ?? []) as FakeNode[];
  const attach = (initial: FakeSurface[]) => {
    surfaces = initial;
    const detach = attachFactoryGlass(root as unknown as HTMLElement, environment);
    resize(...initial);
    return detach;
  };
  return {
    attach,
    body,
    environment,
    filters,
    listeners,
    observed,
    disconnected,
    revoked,
    settle,
    show,
    resize,
    timers,
  };
}

describe("the Factory's glass", () => {
  it("gives every surface a lens sized to it, shared by surfaces of the same size", async () => {
    const glass = setup();
    const card = new FakeSurface(175, 60);
    const twin = new FakeSurface(175, 60);
    const header = new FakeSurface(175, 40, 12);
    glass.attach([card, twin, header]);
    expect(card.properties.has("--glass-lens")).toBe(false);
    await glass.settle();

    expect(glass.body.children).toHaveLength(1);
    const svg = glass.body.children[0] as FakeNode;
    expect(svg.attributes.get("aria-hidden")).toBe("true");
    expect(glass.filters()).toHaveLength(2);
    expect(card.properties.get("--glass-lens")).toBe(twin.properties.get("--glass-lens"));
    expect(header.properties.get("--glass-lens")).not.toBe(card.properties.get("--glass-lens"));
    expect(glass.environment.image).toHaveBeenCalledTimes(2);

    const [filter] = glass.filters();
    const id = filter?.attributes.get("id");
    expect(card.properties.get("--glass-lens")).toBe(`url(#${id})`);
    expect(filter?.attributes.get("width")).toBe("175");
    expect(filter?.attributes.get("height")).toBe("60");
    expect(filter?.attributes.get("color-interpolation-filters")).toBe("sRGB");
    const [map, bend] = filter?.children ?? [];
    expect(map?.name).toBe("feImage");
    expect(map?.attributes.get("href")).toBe("blob:lens-1");
    expect(bend?.name).toBe("feDisplacementMap");
    expect(bend?.attributes.get("scale")).toBe(String(Math.round(lensBezel(175, 60) * 1.4)));
  });

  it("drops a lens while its surface changes size and draws a new one once it settles", async () => {
    const glass = setup();
    const card = new FakeSurface(175, 60);
    glass.attach([card]);
    await glass.settle();
    expect(card.properties.get("--glass-lens")).toBeDefined();

    card.offsetHeight = 90;
    glass.resize(card);
    glass.resize(card);
    // Gone at once, and the old size's filter with it, since nothing else wears it.
    expect(card.properties.has("--glass-lens")).toBe(false);
    expect(glass.filters()).toHaveLength(0);
    expect(glass.revoked).toEqual(["blob:lens-1"]);
    // Only the last change waits to settle.
    expect(glass.timers.size).toBe(1);
    expect(glassSettleMs).toBeGreaterThan(0);

    await glass.settle();
    expect(glass.filters()).toHaveLength(1);
    expect(glass.filters()[0]?.attributes.get("height")).toBe("90");
    expect(card.properties.get("--glass-lens")).toBeDefined();

    // A change that ends at the same size keeps the lens it has.
    glass.resize(card);
    expect(glass.timers.size).toBe(0);
    expect(card.properties.get("--glass-lens")).toBeDefined();
    expect(glass.environment.image).toHaveBeenCalledTimes(2);
  });

  it("gives no lens to a surface too thin for one, such as a card tucked in a stack", async () => {
    const glass = setup();
    const tucked = new FakeSurface(175, 8);
    glass.attach([tucked]);
    await glass.settle();
    expect(tucked.properties.has("--glass-lens")).toBe(false);
    expect(glass.environment.image).not.toHaveBeenCalled();
  });

  it("draws no lens where the browser cannot show one", async () => {
    const glass = setup({ lens: false });
    const card = new FakeSurface(175, 60);
    glass.attach([card]);
    await glass.settle();
    expect(card.properties.has("--glass-lens")).toBe(false);
    expect(glass.environment.image).not.toHaveBeenCalled();
  });

  it("leaves plain frosted glass when the lens map cannot be drawn", async () => {
    const glass = setup({ image: vi.fn(async () => Promise.reject(new Error("no canvas"))) });
    const card = new FakeSurface(175, 60);
    glass.attach([card]);
    await glass.settle();
    expect(card.properties.has("--glass-lens")).toBe(false);
    expect(glass.filters()).toHaveLength(0);
  });

  it("lets go of surfaces that leave the page and follows ones that arrive", async () => {
    const glass = setup();
    const card = new FakeSurface(175, 60);
    glass.attach([card]);
    await glass.settle();

    const arrival = new FakeSurface(200, 60);
    glass.show(arrival);
    expect(glass.observed.has(card)).toBe(false);
    expect(glass.observed.has(arrival)).toBe(true);
    expect(card.properties.has("--glass-lens")).toBe(false);
    expect(glass.revoked).toEqual(["blob:lens-1"]);
    await glass.settle();
    expect(arrival.properties.get("--glass-lens")).toBeDefined();
  });

  it("throws away a lens drawn after its surface already left", async () => {
    let finish: (url: string) => void = () => undefined;
    const glass = setup({
      image: vi.fn(() => new Promise<string>((resolve) => (finish = resolve))),
    });
    const card = new FakeSurface(175, 60);
    glass.attach([card]);
    await glass.settle();
    glass.show();
    finish("blob:late");
    await glass.settle();
    expect(glass.revoked).toEqual(["blob:late"]);
    expect(glass.filters()).toHaveLength(0);
  });

  it("moves each surface's glow to the pointer", () => {
    const glass = setup();
    const card = new FakeSurface(175, 60);
    glass.attach([card]);
    const move = glass.listeners.get("pointermove");
    move?.({ target: card, clientX: 130.4, clientY: 70.6 });
    expect(card.properties.get("--glass-x")).toBe("30px");
    expect(card.properties.get("--glass-y")).toBe("21px");
    // Over the page between surfaces, nothing moves.
    move?.({ target: { closest: () => null }, clientX: 0, clientY: 0 });
    move?.({ target: null, clientX: 0, clientY: 0 });
    expect(card.properties.get("--glass-x")).toBe("30px");
  });

  it("takes everything away when the page goes", async () => {
    const glass = setup();
    const card = new FakeSurface(175, 60);
    const detach = glass.attach([card]);
    await glass.settle();
    glass.listeners.get("pointermove")?.({ target: card, clientX: 110, clientY: 60 });
    glass.resize(card);
    detach();
    expect(glass.timers.size).toBe(0);
    expect(glass.listeners.has("pointermove")).toBe(false);
    expect(glass.disconnected.sort()).toEqual(["sizes", "surfaces"]);
    expect(glass.body.children).toHaveLength(0);
    expect([...card.properties.keys()]).toEqual([]);
  });

  it("throws away a lens drawn after the page went", async () => {
    let finish: (url: string) => void = () => undefined;
    const glass = setup({
      image: vi.fn(() => new Promise<string>((resolve) => (finish = resolve))),
    });
    const card = new FakeSurface(175, 60);
    const detach = glass.attach([card]);
    await glass.settle();
    detach();
    finish("blob:after");
    await glass.settle();
    expect(glass.revoked).toEqual(["blob:after"]);
  });
});
