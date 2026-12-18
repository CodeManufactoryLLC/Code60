import { describe, expect, it, vi } from "vitest";
import { type AskPage, AskStore, askPageKey } from "./ask-store.js";

const page = (label: string, project = `/repo/${label}`): AskPage => ({
  label,
  page: { kind: "project", project },
});

describe("AskStore", () => {
  it("opens on the one assistant and toggles closed", () => {
    const store = new AskStore();
    store.toggle();
    expect(store.snapshot()).toEqual({ open: true, page: undefined });
    store.toggle();
    expect(store.snapshot().open).toBe(false);
  });

  it("shows the latest page offer, and the earlier one again once the latest goes", () => {
    const store = new AskStore();
    const first = store.offer(page("a"));
    const second = store.offer(page("b"));
    expect(store.snapshot().page?.label).toBe("b");
    second();
    expect(store.snapshot().page?.label).toBe("a");
    second();
    expect(store.snapshot().page?.label).toBe("a");
    first();
    expect(store.snapshot().page).toBeUndefined();
  });

  it("keeps the person's choice of chat until another page shows or goes", () => {
    const store = new AskStore();
    const first = store.offer(page("a"));
    store.choose("relay");
    expect(store.snapshot().chat).toBe("relay");
    store.offer(page("b"));
    expect(store.snapshot().chat).toBeUndefined();
    store.choose("spec-run");
    first();
    expect(store.snapshot().chat).toBeUndefined();
  });

  it("never opens the drawer for an offer", () => {
    const store = new AskStore();
    store.offer(page("a"));
    expect(store.snapshot().open).toBe(false);
  });

  it("tells listeners of changes only, and stops once they unsubscribe", () => {
    const store = new AskStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.setOpen(false);
    expect(listener).not.toHaveBeenCalled();
    store.setOpen(true);
    store.offer(page("a"));
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    store.setOpen(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("askPageKey", () => {
  it("changes with what the offer shows", () => {
    const key = askPageKey(page("a"));
    expect(askPageKey(page("a"))).toBe(key);
    expect(askPageKey(page("a", "/repo/other"))).not.toBe(key);
    expect(askPageKey(page("b", "/repo/a"))).not.toBe(key);
  });
});
