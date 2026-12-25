import { describe, expect, it, vi } from "vitest";
import {
  describeUnreadRows,
  syncUnreadDescription,
  UNREAD_DESCRIPTION,
  UNREAD_ROW_ELEMENTS,
} from "./history-unread-description.js";

/** A stand-in for a Lit row: attributes on the host, one button in its render root. */
function row() {
  const attributes = new Map<string, string>();
  const button = {
    attributes: new Map<string, string>(),
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    },
    setAttribute: vi.fn(function (this: { attributes: Map<string, string> }, n: string, v: string) {
      this.attributes.set(n, v);
    }),
    removeAttribute(name: string) {
      this.attributes.delete(name);
    },
  };
  const controllers: { hostConnected?(): void; hostUpdated?(): void; hostDisconnected?(): void }[] =
    [];
  const host = {
    button,
    controllers,
    renderRoot: { querySelector: (selector: string) => (selector === "button" ? button : null) },
    hasAttribute: (name: string) => attributes.has(name),
    setUnread(on: boolean) {
      if (on) attributes.set("data-unread", "");
      else attributes.delete("data-unread");
    },
    addController(controller: (typeof controllers)[number]) {
      controllers.push(controller);
      controller.hostConnected?.();
    },
  };
  return host;
}

/** A row class whose initializers run for each instance it makes. */
function rowClass() {
  const initializers: ((host: ReturnType<typeof row>) => void)[] = [];
  return {
    addInitializer: (initializer: (host: ReturnType<typeof row>) => void) =>
      void initializers.push(initializer),
    make() {
      const host = row();
      for (const initialize of initializers) initialize(host);
      return host;
    },
  };
}

describe("unread row description", () => {
  it("describes the row's button while it shows the dot", () => {
    const host = row();
    syncUnreadDescription(host as never);
    expect(host.button.getAttribute("aria-description")).toBeNull();
    host.setUnread(true);
    syncUnreadDescription(host as never);
    syncUnreadDescription(host as never);
    expect(host.button.getAttribute("aria-description")).toBe(UNREAD_DESCRIPTION);
    // An unchanged description is not written again.
    expect(host.button.setAttribute).toHaveBeenCalledTimes(1);
    host.setUnread(false);
    syncUnreadDescription(host as never);
    expect(host.button.getAttribute("aria-description")).toBeNull();
    // A row still rendering has no button yet.
    syncUnreadDescription({ hasAttribute: () => true, renderRoot: undefined } as never);
  });

  it("keeps new and connected rows in step, on render and when only the attribute changes", async () => {
    const classes = new Map(UNREAD_ROW_ELEMENTS.map((name) => [name, rowClass()]));
    const [panel] = UNREAD_ROW_ELEMENTS;
    // Search results are not rows that can show the dot (REQ-001).
    expect(UNREAD_ROW_ELEMENTS).not.toContain("cds-aichat-history-search-item");
    const connected = row();
    connected.setUnread(true);
    const observers: (() => void)[] = [];
    const stops: ReturnType<typeof vi.fn>[] = [];
    const observe = vi.fn((_host: Element, sync: () => void) => {
      observers.push(sync);
      const stop = vi.fn();
      stops.push(stop);
      return stop;
    });
    const registry = {
      get: (name: string) =>
        name === panel ? (classes.get(panel) as unknown as CustomElementConstructor) : undefined,
      whenDefined: () => new Promise<CustomElementConstructor>(() => {}),
    };
    const root = {
      querySelectorAll: (name: string) => (name === panel ? [connected] : []),
    } as unknown as Document;
    expect(describeUnreadRows(registry, root, observe)).toBe(1);
    // A row already on the page is described at once.
    expect(connected.button.getAttribute("aria-description")).toBe(UNREAD_DESCRIPTION);
    // A new row is described after it renders, and again when only its attribute changes.
    const made = classes.get(panel)?.make();
    if (!made) throw new Error("no row");
    made.setUnread(true);
    observers.at(-1)?.();
    expect(made.button.getAttribute("aria-description")).toBe(UNREAD_DESCRIPTION);
    made.setUnread(false);
    for (const controller of made.controllers) controller.hostUpdated?.();
    expect(made.button.getAttribute("aria-description")).toBeNull();
    for (const controller of made.controllers) controller.hostDisconnected?.();
    expect(stops.at(-1)).toHaveBeenCalled();
    // A second call controls nothing twice.
    describeUnreadRows(registry, root, observe);
    expect(connected.controllers).toHaveLength(1);
    expect(describeUnreadRows(undefined)).toBe(0);
  });

  it("controls a row class defined later, and the rows it already upgraded", async () => {
    const later = rowClass();
    const upgraded = row();
    upgraded.setUnread(true);
    let define: ((value: CustomElementConstructor) => void) | undefined;
    const registry = {
      get: () => undefined,
      whenDefined: () =>
        new Promise<CustomElementConstructor>((resolve) => {
          define = resolve;
        }),
    };
    const root = { querySelectorAll: () => [upgraded] } as unknown as Document;
    expect(describeUnreadRows(registry, root, () => undefined)).toBe(0);
    define?.(later as unknown as CustomElementConstructor);
    await vi.waitFor(() =>
      expect(upgraded.button.getAttribute("aria-description")).toBe(UNREAD_DESCRIPTION),
    );
    expect(later.make().controllers).toHaveLength(1);
  });
});
