import type { DependencyList } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ApplicationClient, ReviewContent } from "../bridge/index.js";
import { type ReviewAddress, useReviewFile } from "./review-content.js";

type Slot = { value?: unknown; dependencies?: DependencyList; cleanup?: unknown };
const hooks = vi.hoisted(() => ({ slots: [] as Slot[], index: 0 }));
vi.mock("react", async (original) => {
  const slot = () => {
    const index = hooks.index++;
    hooks.slots[index] ??= {};
    return hooks.slots[index];
  };
  return {
    ...(await original<typeof import("react")>()),
    useState: (initial: unknown) => {
      const state = slot();
      if (!Object.hasOwn(state, "value")) state.value = initial;
      return [
        state.value,
        (next: unknown) => {
          state.value = typeof next === "function" ? next(state.value) : next;
        },
      ];
    },
    useEffect: (effect: () => unknown, dependencies: DependencyList) => {
      const state = slot();
      const before = state.dependencies;
      if (before && dependencies.every((value, index) => Object.is(value, before[index]))) return;
      if (typeof state.cleanup === "function") state.cleanup();
      state.dependencies = dependencies;
      state.cleanup = effect();
    },
  };
});

const content = (path: string) =>
  ({
    file: { path, status: "modified" },
    original: "",
    modified: path,
  }) as unknown as ReviewContent;
const address = (fileKey: string): ReviewAddress => ({
  reviewId: "review",
  revisionId: "revision",
  fileKey,
  label: "Worker",
});

beforeEach(() => {
  hooks.slots = [];
});

it("keeps the last loaded file on hand while the next one loads, so its editor stays mounted", async () => {
  const pending = new Map<string, (value: ReviewContent) => void>();
  const api = {
    readReviewFile: ({ fileKey }: { fileKey: string }) =>
      new Promise<ReviewContent>((resolve) => pending.set(fileKey, resolve)),
    cancelDiff: async () => {},
  } as unknown as ApplicationClient;
  const render = (fileKey: string) => {
    hooks.index = 0;
    return useReviewFile(api, "/project", address(fileKey));
  };
  expect(render("a").content).toBeUndefined();
  pending.get("a")?.(content("a.ts"));
  await vi.waitFor(() => expect(render("a").content).toEqual(content("a.ts")));
  expect(render("a").previous).toBeUndefined();

  const switching = render("b");
  expect(switching.content).toBeUndefined();
  expect(switching.previous).toEqual({ fileKey: "a", content: content("a.ts") });
  pending.get("b")?.(content("b.ts"));
  await vi.waitFor(() => expect(render("b").content).toEqual(content("b.ts")));
  expect(render("b").previous).toBeUndefined();
});
