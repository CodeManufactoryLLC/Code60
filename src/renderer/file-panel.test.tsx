import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ApplicationClient, ReviewSummary } from "../bridge/index.js";
import { FilePanel } from "./file-panel.js";
import { emptyFileTabs, updateFileTabs } from "./file-tabs.js";
import type { FileBrowser } from "./files.js";

const review = (id: string, title: string, chatId: string | null): ReviewSummary => ({
  id,
  version: 1,
  project: "/project",
  title,
  originChatId: chatId,
  chatId,
  turn: 1,
  workers: [],
  revisions: [
    { id: `${id}-one`, at: "2026-11-07T00:00:00Z" },
    { id: `${id}-two`, at: "2026-11-08T00:00:00Z" },
  ],
  submissions: [],
});

it("offers recall beside Files without opening it automatically and never mounts hidden recall content", () => {
  const memoryDetail = vi.fn();
  const api = { memoryDetail } as unknown as ApplicationClient;
  const render = (kind: "recall" | "blank", active: boolean, open: boolean) =>
    renderToStaticMarkup(
      <FilePanel
        tabs={updateFileTabs(emptyFileTabs(), { type: kind })}
        onAction={() => {}}
        browser={{} as FileBrowser}
        open={open}
        active={active}
        onOpenProject={() => {}}
        onToggle={() => {}}
        api={api}
        recallSource={{ owner: "owner", runId: "run", events: [] }}
      />,
    );
  const blank = render("blank", true, true);
  expect(blank).toContain("Open Files");
  expect(blank).toContain("Open Memory Recall");
  expect(blank).not.toContain('class="memory-recall"');
  for (const [active, open] of [
    [false, true],
    [true, false],
    [false, false],
  ] as const)
    expect(render("recall", active, open)).not.toContain('class="memory-recall"');
  expect(render("recall", true, true)).toContain('class="memory-recall"');
  expect(memoryDetail).not.toHaveBeenCalled();
});

it.each(["empty", "blank"])("groups %s tab choices in one centered action list", (state) => {
  const empty = emptyFileTabs();
  const html = renderToStaticMarkup(
    <FilePanel
      tabs={state === "blank" ? updateFileTabs(empty, { type: "blank" }) : empty}
      onAction={() => {}}
      browser={{} as FileBrowser}
      open
      active
      onOpenProject={() => {}}
      onToggle={() => {}}
      emptyContent={<button type="button">Open Changes</button>}
    />,
  );
  const actions = html.match(/class="file-panel-empty-actions">(.*?)<\/div>/)?.[1] ?? "";
  expect(actions).toContain(">Open Changes</button>");
  expect(actions).toContain(">Open Files</button>");
  expect(actions).toContain(">Open Memory Recall</button>");
  expect(actions.match(/<button/g)).toHaveLength(3);
  expect(html.match(/class="file-panel-empty"/g)).toHaveLength(1);
});

it("lists Changes by file without reading reviews during render", () => {
  const readReview = vi.fn();
  const api = { readReview } as unknown as ApplicationClient;
  const render = (reviews: ReviewSummary[]) =>
    renderToStaticMarkup(
      <FilePanel
        tabs={updateFileTabs(emptyFileTabs(), { type: "changes" })}
        onAction={() => {}}
        browser={{} as FileBrowser}
        open
        active
        api={api}
        reviews={reviews}
        onOpenProject={() => {}}
        onToggle={() => {}}
      />,
    );
  const html = render([review("current", "Current task", "chat")]);
  expect(html).toContain('aria-label="Changed files"');
  expect(html).toContain("Loading changes…");
  expect(html).not.toMatch(/Revision \d|<select|review-panel|monaco/);
  expect(render([])).toContain("No changes yet.");
  expect(readReview).not.toHaveBeenCalled();
});

it.each(["blank", "recall", "changes"] as const)("omits Close from the %s page", (kind) => {
  const html = renderToStaticMarkup(
    <FilePanel
      tabs={updateFileTabs(emptyFileTabs(), { type: kind })}
      onAction={() => {}}
      browser={{} as FileBrowser}
      open
      active={false}
      onOpenProject={() => {}}
      onToggle={() => {}}
    />,
  );
  expect(html).not.toContain('aria-label="Close current tab"');
});

it("offers Open Terminal in blank actions and keeps open terminal slots mounted across tab switches", () => {
  const api = {} as unknown as ApplicationClient;
  const blankHtml = renderToStaticMarkup(
    <FilePanel
      tabs={updateFileTabs(emptyFileTabs(), { type: "blank" })}
      onAction={() => {}}
      browser={{} as FileBrowser}
      open
      active
      api={api}
      terminalSource={{ target: { kind: "relay" }, label: "Relay" }}
      onOpenProject={() => {}}
      onToggle={() => {}}
    />,
  );
  expect(blankHtml).toContain(">Open Terminal</button>");

  let tabs = updateFileTabs(emptyFileTabs(), {
    type: "terminal",
    target: { kind: "relay" },
    label: "Relay",
  });
  tabs = updateFileTabs(tabs, { type: "explorer" });
  const switchedHtml = renderToStaticMarkup(
    <FilePanel
      tabs={tabs}
      onAction={() => {}}
      browser={{} as FileBrowser}
      open
      active
      api={api}
      terminalSource={{ target: { kind: "relay" }, label: "Relay" }}
      onOpenProject={() => {}}
      onToggle={() => {}}
    />,
  );
  expect(switchedHtml).toContain('class="file-panel-terminal-slot" hidden=""');
  expect(switchedHtml).toContain('aria-label="Terminal for Relay"');
});
