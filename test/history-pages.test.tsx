import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DesktopRun } from "../src/bridge/index.js";
import type { RunEvent } from "../src/core/index.js";
import { EventsPage } from "../src/renderer/events.js";
import { MessagesPage } from "../src/renderer/messages.js";
import { ALL_PROJECTS } from "../src/renderer/plugins/index.js";
import {
  type HistoryPageProps,
  type Transcripts,
  useTranscripts,
} from "../src/renderer/transcripts.js";
import { defaultTextStyles } from "../src/renderer/typography.js";

const forwarded = vi.hoisted(() => ({ options: undefined as Record<string, unknown> | undefined }));
// The desktop is client-only; render its stores from their current snapshot.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: (...args: Parameters<typeof actual.useSyncExternalStore>) =>
      actual.useSyncExternalStore(args[0], args[1], args[2] ?? args[1]),
  };
});
vi.mock("../src/renderer/data-table.js", () => ({
  DataTable: (options: Record<string, unknown>) => {
    forwarded.options = options;
    return createElement("section");
  },
}));

const events: Record<string, readonly RunEvent[]> = {
  a1: [{ runId: "a1", at: "2026-01-01T00:00:00.000Z", type: "prompt", turn: 1, text: "Hi" }],
  b1: [{ runId: "b1", at: "2026-01-02T00:00:00.000Z", type: "prompt", turn: 1, text: "Yo" }],
};
const data = { events, errors: {}, pending: 0, read: vi.fn(), retry: vi.fn() } as Transcripts;
const table = {
  lines: { horizontal: true, vertical: false, heading: true },
  density: "medium" as const,
  fit: true,
  textStyles: defaultTextStyles,
};
const props = (extra: Partial<HistoryPageProps>): HistoryPageProps => ({
  runs: [
    { record: { id: "a1", agent: "codex" }, project: "alpha" },
    { record: { id: "b1", agent: "claude" }, project: "beta" },
  ],
  data,
  projects: [
    { id: "stored-a", path: "/repos/alpha", active: false, loaded: false },
    { id: "stored-b", path: "/repos/beta", active: false, loaded: false },
  ],
  filter: ALL_PROJECTS,
  workspace: "/data/default.sqlite",
  onFilter: vi.fn(),
  ...extra,
});

describe.each([
  ["Events", (value: HistoryPageProps) => <EventsPage {...value} {...table} onOpen={vi.fn()} />],
  ["Messages", (value: HistoryPageProps) => <MessagesPage {...value} {...table} />],
])("%s page", (_name, page) => {
  it("lists every project's runs, each named by its project, with a project filter", () => {
    forwarded.options = undefined;
    renderToStaticMarkup(page(props({})));
    const options = forwarded.options as unknown as Record<string, unknown>;
    const rows = options.rows as { project: string }[];
    expect(rows.map((row) => row.project).sort()).toEqual(["alpha", "beta"]);
    expect((options.columns as { key: string }[]).some((column) => column.key === "project")).toBe(
      true,
    );
    const filter = renderToStaticMarkup(options.pageActionBar as ReactElement);
    expect(filter).toContain("All projects");
    expect(filter).toContain("beta");
  });

  it("asks for a project when none is known", () => {
    forwarded.options = undefined;
    const markup = renderToStaticMarkup(page(props({ runs: [], projects: [] })));
    expect(forwarded.options).toBeUndefined();
    expect(markup).toContain("Open a project to view its");
  });
});

const probe = vi.hoisted(() => ({ transcripts: undefined as unknown }));
function TranscriptProbe({
  api,
  runs,
}: {
  api: Parameters<typeof useTranscripts>[0];
  runs: DesktopRun[];
}) {
  probe.transcripts = useTranscripts(api, "other-projects", false, runs);
  return null;
}

it("reads another project's saved transcript through the project that holds it", async () => {
  const action = vi.fn(async (_action: unknown) => []);
  const run = {
    projectId: "runtime-b",
    record: { id: "b1", agent: "codex", status: "finished", turns: 1 },
  } as unknown as DesktopRun;
  renderToStaticMarkup(<TranscriptProbe api={{ action } as never} runs={[run]} />);
  await (probe.transcripts as Transcripts).read();
  expect(action).toHaveBeenCalledWith({ type: "events", id: "b1", projectId: "runtime-b" });
});
