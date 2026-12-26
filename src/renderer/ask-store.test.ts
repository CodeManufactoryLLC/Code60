import { describe, expect, it, vi } from "vitest";
import { type AskPage, AskStore, askPageKey } from "./ask-store.js";

const page = (label: string, project = `/repo/${label}`): AskPage => ({
  label,
  page: { kind: "project", project },
});

describe("AskStore", () => {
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

  it("tells listeners of offers, and stops once they unsubscribe", () => {
    const store = new AskStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    expect(listener).not.toHaveBeenCalled();
    const withdraw = store.offer(page("a"));
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    withdraw();
    expect(listener).toHaveBeenCalledTimes(1);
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
