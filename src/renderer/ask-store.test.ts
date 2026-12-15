import { describe, expect, it, vi } from "vitest";
import { AskStore, assistantSlot } from "./ask-store.js";

describe("AskStore", () => {
  it("opens on Relay while no page offers an assistant, and toggles closed", () => {
    const store = new AskStore();
    store.toggle();
    expect(store.snapshot()).toMatchObject({ open: true, view: "relay", assistant: undefined });
    store.toggle();
    expect(store.snapshot().open).toBe(false);
  });

  it("opens on the offered assistant, and the person can switch to Relay", () => {
    const store = new AskStore();
    const withdraw = store.offer("Spec assistant");
    store.setOpen(true);
    expect(store.snapshot()).toMatchObject({ open: true, view: "assistant" });
    store.setView("relay");
    expect(store.snapshot().view).toBe("relay");
    // Opening again starts from the assistant.
    store.setOpen(false);
    store.setOpen(true);
    expect(store.snapshot().view).toBe("assistant");
    withdraw();
    expect(store.snapshot()).toMatchObject({ view: "relay", assistant: undefined });
  });

  it("shows the latest offer, and the earlier one again once the latest goes", () => {
    const store = new AskStore();
    const first = store.offer("First");
    const second = store.offer("Second");
    expect(store.snapshot().assistant).toBe("Second");
    second();
    expect(store.snapshot().assistant).toBe("First");
    second();
    expect(store.snapshot().assistant).toBe("First");
    first();
    expect(store.snapshot().assistant).toBeUndefined();
  });

  it("opens on the assistant when a page starts one", () => {
    const store = new AskStore();
    store.offer("Spec assistant");
    store.setOpen(true);
    store.setView("relay");
    store.showAssistant();
    expect(store.snapshot()).toMatchObject({ open: true, view: "assistant" });
  });

  it("tells listeners of changes only, and stops once they unsubscribe", () => {
    const store = new AskStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.setOpen(false);
    store.setView("relay");
    store.setSlot(null);
    expect(listener).not.toHaveBeenCalled();
    const slot = {} as HTMLElement;
    store.setSlot(slot);
    expect(store.snapshot().slot).toBe(slot);
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
    store.setOpen(true);
    expect(listener).toHaveBeenCalledOnce();
  });
});

describe("assistantSlot", () => {
  const slot = {} as HTMLElement;
  const shown = { open: true, view: "assistant", assistant: "Spec assistant", slot } as const;

  it("is the drawer's slot while the drawer shows this page's assistant", () => {
    expect(assistantSlot(shown, "Spec assistant", true)).toBe(slot);
  });

  it("is nowhere while the page is hidden, the drawer is closed or shows something else", () => {
    expect(assistantSlot(shown, "Spec assistant", false)).toBeNull();
    expect(assistantSlot({ ...shown, open: false }, "Spec assistant", true)).toBeNull();
    expect(assistantSlot({ ...shown, view: "relay" }, "Spec assistant", true)).toBeNull();
    expect(assistantSlot(shown, "Other", true)).toBeNull();
  });
});
