import { describe, expect, it, vi } from "vitest";
import { type AskPage, AskStore, askPageKey } from "./ask-store.js";

const page = (label: string, actions: AskPage["actions"] = []): AskPage => ({
  label,
  page: { kind: "project", project: `/repo/${label}` },
  actions,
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
  it("changes with what the offer shows, not with its handlers", () => {
    const approve = { id: "approve", label: "Approve requirements", run: () => {} };
    const key = askPageKey(page("a", [approve]));
    expect(askPageKey(page("a", [{ ...approve, run: () => {} }]))).toBe(key);
    expect(askPageKey(page("a", [{ ...approve, disabled: true }]))).not.toBe(key);
    expect(askPageKey(page("a", []))).not.toBe(key);
    expect(askPageKey(page("b", [approve]))).not.toBe(key);
  });
});
