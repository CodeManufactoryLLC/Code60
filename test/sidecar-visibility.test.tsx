import { afterEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  return { ...actual, ...runtime.current.hooks };
});

import { sidecarShownFor, useSidecarVisibility } from "../src/renderer/sidecar-visibility.js";

// R5.4 and R5.5: Code60 opens the Sidecar by itself only for the Campaign Manager's chat, the
// first time; every other chat keeps the window's Sidecar as the person left it.

afterEach(() => runtime.current?.unmount());

const read = () =>
  runtime.current?.render(() => useSidecarVisibility()) as ReturnType<typeof useSidecarVisibility>;
const A = "assistant:a";
const B = "owner:w";

describe("useSidecarVisibility", () => {
  it("opens it for the Campaign Manager's chat alone, and leaves a hidden Sidecar hidden elsewhere", () => {
    read().change(false);
    expect(read().shownFor(A)).toBe(false);
    // The first visit of B opens its Sidecar.
    read().revealFor(B);
    expect(read().shownFor(B)).toBe(true);
    // Back to A: still hidden, for other chats and for B's subagent alike.
    expect(read().shownFor(A)).toBe(false);
    expect(read().shownFor("worker:r")).toBe(false);
    expect(read().open).toBe(false);
    // And B keeps its own, which Code60 opened.
    expect(read().shownFor(B)).toBe(true);
  });

  it("leaves a shown Sidecar shown everywhere, with nothing of its own for B", () => {
    read().revealFor(B);
    expect(read().shownFor(A)).toBe(true);
    expect(read().shownFor(B)).toBe(true);
    expect(read().revealedFor).toBeUndefined();
  });

  it("follows the person's own choice from then on, in B and everywhere else", () => {
    read().change(false);
    read().revealFor(B);
    // The person hides it in B: B stays hidden, also when they come back.
    read().change(false);
    expect(read().shownFor(B)).toBe(false);
    expect(read().shownFor(A)).toBe(false);
    // Showing it in A is a plain toggle of the window's Sidecar.
    read().change(true);
    expect(read().shownFor(A)).toBe(true);
    expect(read().shownFor(B)).toBe(true);
    read().change(false);
    expect(read().shownFor(A)).toBe(false);
    expect(read().shownFor(B)).toBe(false);
  });

  it("keeps one opened chat: a second Campaign Manager's first visit takes it over", () => {
    const C = "owner:v";
    read().change(false);
    read().revealFor(B);
    read().revealFor(C);
    expect(read().shownFor(C)).toBe(true);
    // Back in B, its first visit is over: it has the window's hidden Sidecar again (R5.4).
    expect(read().shownFor(B)).toBe(false);
    expect(read().shownFor(A)).toBe(false);
  });

  it("marks the narrow layout's Sidecar as asked for only in the chat it was opened for", () => {
    read().change(false);
    read().revealFor(B);
    expect(read().mobileExplicitFor(B)).toBe(true);
    expect(read().mobileExplicitFor(A)).toBe(false);
    read().change(true);
    expect(read().mobileExplicitFor(A)).toBe(true);
  });
});

describe("sidecarShownFor", () => {
  it("is the window's choice, or the one chat Code60 opened it for", () => {
    expect(sidecarShownFor(true, undefined, A)).toBe(true);
    expect(sidecarShownFor(false, undefined, B)).toBe(false);
    expect(sidecarShownFor(false, B, B)).toBe(true);
    expect(sidecarShownFor(false, B, A)).toBe(false);
    expect(sidecarShownFor(false, B, undefined)).toBe(false);
  });
});
