import type React from "react";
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
    { id: `${id}-one`, at: "2026-11-07T00:00:00Z", fileCount: 1 },
    { id: `${id}-two`, at: "2026-11-08T00:00:00Z", fileCount: 1 },
  ],
  submissions: [],
});

it("shows Memory Recall only while its tab is on show and never mounts hidden recall content", () => {
  const memoryDetail = vi.fn();
  const api = { memoryDetail } as unknown as ApplicationClient;
  const render = (tabs: ReturnType<typeof emptyFileTabs>, active: boolean, open: boolean) =>
    renderToStaticMarkup(
      <FilePanel
        tabs={tabs}
        onAction={() => {}}
        browser={{} as FileBrowser}
        open={open}
        active={active}
        onOpenProject={() => {}}
        api={api}
        recallSource={{ owner: "owner", runId: "run", events: [] }}
      />,
    );
  const empty = render(emptyFileTabs(), true, true);
  expect(empty).toContain("chat-sidecar-new-tab");
  expect(empty).not.toContain('class="memory-recall"');
  const recallTabs = updateFileTabs(emptyFileTabs(), { type: "recall" });
  for (const [active, open] of [
    [false, true],
    [true, false],
    [false, false],
  ] as const)
    expect(render(recallTabs, active, open)).not.toContain('class="memory-recall"');
  const recall = render(recallTabs, true, true);
  expect(recall).toContain('class="memory-recall"');
  expect(recall).toContain('aria-label="Memory Recall"');
  expect(memoryDetail).not.toHaveBeenCalled();
});

it("shows the New Tab empty page when no Sidecar tabs are open yet", () => {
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
  expect(html).toContain(">New Tab<");
  for (const label of ["File Explorer", "Terminal", "Changes", "Memory Recall"])
    expect(html).toContain(`>${label}<`);
});

it("shows a campaign's Home in its tab, and offers it first on the New Tab page of a campaign chat", () => {
  const panel = (tabs: ReturnType<typeof emptyFileTabs>, campaignHome?: React.ReactNode) =>
    renderToStaticMarkup(
      <FilePanel
        tabs={tabs}
        onAction={() => {}}
        browser={{} as FileBrowser}
        open
        active
        onOpenProject={() => {}}
        campaignHome={campaignHome}
      />,
    );
  const home = <section aria-label="Orders home">Agents</section>;
  const offered = panel(emptyFileTabs(), home);
  expect(offered.indexOf(">Campaign Home<")).toBeGreaterThan(-1);
  expect(offered.indexOf(">Campaign Home<")).toBeLessThan(offered.indexOf(">File Explorer<"));
  expect(offered).not.toContain("Orders home");
  // A chat of no campaign is offered no such choice.
  expect(panel(emptyFileTabs())).not.toContain("Campaign Home");

  const tabs = updateFileTabs(emptyFileTabs(), { type: "campaign-home" });
  const shown = panel(tabs, home);
  expect(shown).toContain('class="chat-sidecar-campaign-home"');
  expect(shown).toContain('aria-label="Orders home"');
  expect(shown).toContain('aria-label="Campaign Home"');
  // Without a database the tab still shows the campaign, which needs no project files.
  expect(shown).not.toContain("Connect a database");
  // The chat stopped belonging to a campaign: nothing of one is shown while the tab closes.
  expect(panel(tabs)).not.toContain("Orders home");
});

it("shows a status in an open Campaign Home tab while its campaign is not known yet", () => {
  const tabs = updateFileTabs(emptyFileTabs(), { type: "campaign-home" });
  const panel = (shown: typeof tabs, status?: React.ReactNode) =>
    renderToStaticMarkup(
      <FilePanel
        tabs={shown}
        onAction={() => {}}
        browser={{} as FileBrowser}
        open
        active
        onOpenProject={() => {}}
        campaignHomeStatus={status}
      />,
    );
  const status = <p role="status">Loading campaign…</p>;
  const html = panel(tabs, status);
  expect(html).toContain(
    '<div class="chat-sidecar-campaign-home"><p role="status">Loading campaign…</p></div>',
  );
  // A status is not a campaign: the New Tab page offers no Campaign Home for it.
  const empty = panel(emptyFileTabs(), status);
  expect(empty).not.toContain("Campaign Home");
  expect(empty).not.toContain("Loading campaign");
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

it("keeps every open terminal tab mounted while another tab shows, and says when there is none", () => {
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
  const none = updateFileTabs(emptyFileTabs(), {
    type: "terminal",
    target: null,
    label: "Relay",
  });
  expect(render(none, "This agent's worktree was deleted.")).toContain(
    "This agent&#x27;s worktree was deleted.",
  );
  expect(render(none)).toContain("No terminal is available for this chat.");

  let tabs = updateFileTabs(emptyFileTabs(), {
    type: "terminal",
    target: { kind: "relay" },
    label: "Relay",
  });
  tabs = updateFileTabs(tabs, {
    type: "terminal",
    target: { kind: "relay" },
    label: "Relay",
  });
  tabs = updateFileTabs(tabs, { type: "changes" });
  const switchedHtml = render(tabs);
  expect(switchedHtml.match(/class="file-panel-terminal-slot" hidden=""/g)).toHaveLength(2);
  expect(switchedHtml).toContain('aria-label="Terminal for Relay"');
});

it("renders the active File Explorer or file preview directly without a nested tab strip", () => {
  const browser = {
    root: "/project",
    roots: [{ path: "/project", label: "project" }],
    directories: [],
    expanded: [],
    selected: null,
    hidden: false,
    preview: null,
    workspace: "w",
    error: "",
  } as unknown as FileBrowser;
  const explorerTabs = updateFileTabs(emptyFileTabs(), { type: "browse" });
  const explorerHtml = renderToStaticMarkup(
    <FilePanel
      tabs={explorerTabs}
      onAction={() => {}}
      browser={browser}
      open
      active
      onOpenProject={() => {}}
    />,
  );
  expect(explorerHtml).toContain('aria-label="File Explorer"');
  expect(explorerHtml).not.toContain('role="tablist"');

  const fileTabs = updateFileTabs(explorerTabs, { type: "file", path: "two.txt" });
  const fileHtml = renderToStaticMarkup(
    <FilePanel
      tabs={fileTabs}
      onAction={() => {}}
      browser={browser}
      open
      active
      onOpenProject={() => {}}
    />,
  );
  expect(fileHtml).toContain('aria-label="Files: two.txt"');
  expect(fileHtml).not.toContain('role="tablist"');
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
