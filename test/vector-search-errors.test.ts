import { afterEach, beforeEach, expect, it, vi } from "vitest";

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

import type { CodebaseIndexedRepository } from "../src/contracts/codebase-search.js";
import { ErrorNotice } from "../src/renderer/error-notice.js";
import { VectorSearchPage } from "../src/renderer/vector-search-page.js";
import { elements } from "./support/hook-harness.js";

const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};

const repo: CodebaseIndexedRepository = {
  repoKey: "repo-key",
  name: "code60",
  topLevel: "/repo",
  commonDir: "/repo/.git",
  branch: "main",
  ref: "refs/heads/main",
  commit: "a".repeat(40),
  status: "ready",
  modelId: "model",
  chunkerId: "chunker",
  fileCount: 1,
  chunkCount: 1,
  sizeBytes: 1,
  indexedAt: "2026-11-27T12:00:00.000Z",
  lastSyncAt: "2026-11-27T12:00:00.000Z",
  lastDurationMs: 1,
  fetchStatus: "no_remote",
  fetchWarning: null,
  lastError: null,
  languages: [],
};

beforeEach(() => {
  vi.stubGlobal("document", { hidden: false, addEventListener() {}, removeEventListener() {} });
});
afterEach(() => {
  harness().unmount();
  vi.unstubAllGlobals();
});

it("reports each failed index request with its own message", async () => {
  let loads = 0;
  // Failures with no message of their own fall back to the page's wording.
  const fail = async () => {
    throw {};
  };
  const api = {
    codebaseIndexOverview: vi.fn(async () => {
      if (loads++ === 0) throw {};
      return {
        generatedAt: "2026-11-27T12:00:00.000Z",
        model: "model",
        storeBytes: 0,
        maxRepositories: 24,
        maxChunksPerRepository: 20_000,
        repositories: [repo],
      };
    }),
    codebaseIndexAdd: fail,
    codebaseIndexReindex: fail,
    codebaseIndexRemove: fail,
    codebaseIndexSearch: fail,
    onCodebaseIndexChanged: () => () => {},
  };
  const render = () =>
    harness().render(() => VectorSearchPage({ api: api as never, active: true }));
  const tree = () => elements(render());
  const notices = () =>
    tree()
      .filter((node) => node.type === ErrorNotice)
      .map((node) => node.props.message);
  const shows = (message: string) => vi.waitFor(() => expect(notices()).toContain(message));
  const withProp = (name: string, value?: unknown) =>
    tree().find((node) =>
      value === undefined ? node.props[name] !== undefined : node.props[name] === value,
    )?.props;

  render();
  await shows("Could not load vector index status.");

  const title = withProp("primaryAction") as {
    primaryAction: { run(): void };
    actionBarItems: { props: { onRefresh(): void } };
  };
  title.primaryAction.run();
  await shows("Could not index repository.");

  // The refresh button sits in the title bar, outside the page tree.
  title.actionBarItems.props.onRefresh();
  await vi.waitFor(() => expect(withProp("aria-label", "Re-index code60")).toBeDefined());

  (withProp("aria-label", "Re-index code60") as { onClick(): void }).onClick();
  await shows("Could not re-index code60.");
  (withProp("aria-label", "Remove code60 index") as { onClick(): void }).onClick();
  await shows("Could not remove index for code60.");

  (withProp("id", "vector-search-query-input") as { onChange(event: unknown): void }).onChange({
    target: { value: "token budget" },
  });
  (withProp("onSubmit") as { onSubmit(event: unknown): void }).onSubmit({ preventDefault() {} });
  await shows("Could not search the codebase.");
});
