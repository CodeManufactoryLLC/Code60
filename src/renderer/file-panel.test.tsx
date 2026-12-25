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

it("shows Memory Recall only while its view is on show and never mounts hidden recall content", () => {
  const memoryDetail = vi.fn();
  const api = { memoryDetail } as unknown as ApplicationClient;
  const render = (view: "recall" | "chat", active: boolean, open: boolean) =>
    renderToStaticMarkup(
      <FilePanel
        tabs={updateFileTabs(emptyFileTabs(), { type: "view", view })}
        onAction={() => {}}
        browser={{} as FileBrowser}
        open={open}
        active={active}
        onOpenProject={() => {}}
        api={api}
        recallSource={{ owner: "owner", runId: "run", events: [] }}
      />,
    );
  const chat = render("chat", true, true);
  expect(chat).toMatch(/<section[^>]*hidden=""/);
  expect(chat).not.toContain('class="memory-recall"');
  for (const [active, open] of [
    [false, true],
    [true, false],
    [false, false],
  ] as const)
    expect(render("recall", active, open)).not.toContain('class="memory-recall"');
  const recall = render("recall", true, true);
  expect(recall).toContain('class="memory-recall"');
  expect(recall).toContain('aria-label="Memory Recall"');
  expect(memoryDetail).not.toHaveBeenCalled();
});

it("offers no blank choices: the chat's views are chosen in its switcher", () => {
  const html = renderToStaticMarkup(
    <FilePanel
      tabs={emptyFileTabs()}
      onAction={() => {}}
      browser={{} as FileBrowser}
      open
      active
      onOpenProject={() => {}}
    />,
  );
  expect(html).not.toMatch(/Open (Files|Changes|Memory Recall|Terminal)/);
  expect(html).not.toContain("file-panel-empty-actions");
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
      />,
    );
  const html = render([review("current", "Current task", "chat")]);
  expect(html).toContain('aria-label="Changed files"');
  expect(html).toContain("Loading changes…");
  expect(html).not.toMatch(/Revision \d|<select|review-panel|monaco/);
  expect(render([])).toContain("No changes yet.");
  expect(readReview).not.toHaveBeenCalled();
});

it.each(["browse", "recall", "changes"] as const)("omits Close from the %s view", (kind) => {
  const html = renderToStaticMarkup(
    <FilePanel
      tabs={updateFileTabs(emptyFileTabs(), { type: kind })}
      onAction={() => {}}
      browser={{} as FileBrowser}
      open
      active={false}
      onOpenProject={() => {}}
    />,
  );
  expect(html).not.toContain('aria-label="Close current tab"');
});

it("keeps the chat's one terminal mounted while another view shows, and says when there is none", () => {
  const api = {} as unknown as ApplicationClient;
  const render = (tabs: ReturnType<typeof emptyFileTabs>, unavailable?: string) =>
    renderToStaticMarkup(
      <FilePanel
        tabs={tabs}
        onAction={() => {}}
        browser={{} as FileBrowser}
        open
        active
        api={api}
        terminalSource={{ target: null, label: "Relay", unavailable }}
        onOpenProject={() => {}}
      />,
    );
  const none = updateFileTabs(emptyFileTabs(), { type: "view", view: "terminal" });
  expect(render(none, "This agent's worktree was deleted.")).toContain(
    "This agent&#x27;s worktree was deleted.",
  );
  expect(render(none)).toContain("No terminal is available for this chat.");

  let tabs = updateFileTabs(emptyFileTabs(), {
    type: "terminal",
    target: { kind: "relay" },
    label: "Relay",
  });
  tabs = updateFileTabs(tabs, { type: "changes" });
  const switchedHtml = render(tabs);
  expect(switchedHtml).toContain('class="file-panel-terminal-slot" hidden=""');
  expect(switchedHtml).toContain('aria-label="Terminal for Relay"');
});

it("shows the Files view's own row: the Explorer first, then each open file", () => {
  const browser = {
    root: "/project",
    roots: [{ path: "/project", label: "project" }],
    preview: null,
    workspace: "w",
    error: "",
  } as unknown as FileBrowser;
  let tabs = updateFileTabs(emptyFileTabs(), { type: "file", path: "src/one.txt" });
  tabs = updateFileTabs(tabs, { type: "file", path: "two.txt" });
  const html = renderToStaticMarkup(
    <FilePanel
      tabs={tabs}
      onAction={() => {}}
      browser={browser}
      open
      active
      onOpenProject={() => {}}
    />,
  );
  expect(html).toContain('aria-label="Files: two.txt"');
  expect(html).toContain('role="tablist" aria-label="Open files"');
  expect(html.indexOf(">Explorer<")).toBeLessThan(html.indexOf(">one.txt<"));
  expect(html.indexOf(">one.txt<")).toBeLessThan(html.indexOf(">two.txt<"));
  expect(html).toMatch(/aria-selected="true" tabindex="0" data-file-tab="\d+"/);
  expect(html).toContain('aria-label="Close two.txt"');
  expect(html).not.toContain('aria-label="Close Explorer"');
});

it("keeps Memory Recall and Review Preview mounted while the window is hidden", () => {
  vi.stubGlobal("document", { visibilityState: "hidden" });
  try {
    const api = { memoryDetail: vi.fn() } as unknown as ApplicationClient;
    const render = (tabs: ReturnType<typeof emptyFileTabs>) =>
      renderToStaticMarkup(
        <FilePanel
          tabs={tabs}
          onAction={() => {}}
          browser={{} as FileBrowser}
          open
          active
          onOpenProject={() => {}}
          api={api}
          recallSource={{ owner: "owner", runId: "run", events: [] }}
        />,
      );
    expect(render(updateFileTabs(emptyFileTabs(), { type: "recall" }))).toContain(
      'class="memory-recall"',
    );
    const preview = updateFileTabs(emptyFileTabs(), {
      type: "revision",
      reviewId: "review",
      revisionId: "revision",
      title: "Review",
      scope: { kind: "project", project: "/project" } as never,
    });
    expect(render(preview)).toContain("Loading preview…");
  } finally {
    vi.unstubAllGlobals();
  }
});
