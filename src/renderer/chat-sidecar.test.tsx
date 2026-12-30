import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ChatSidecarStrip,
  clampSidecarRatio,
  DEFAULT_SIDECAR_RATIO,
  SidecarNewTabPage,
  sidecarChoiceAction,
  sidecarRowKey,
} from "./chat-sidecar.js";
import { emptyFileTabs, sidecarChoicesFor, updateFileTabs } from "./file-tabs.js";

describe("ChatSidecarStrip and SidecarNewTabPage", () => {
  it("renders an empty strip without tabs or + trigger when no tabs are open, and lists the 5 New Tab choices", () => {
    const strip = renderToStaticMarkup(
      <ChatSidecarStrip
        projectFiles
        tabs={emptyFileTabs()}
        onAction={vi.fn()}
        onChooseNew={vi.fn()}
      />,
    );
    expect(strip).toContain("chat-sidecar-tab-strip");
    expect(strip).not.toContain('role="tablist"');
    expect(strip).not.toContain("Open sidecar tab");

    const newTab = renderToStaticMarkup(<SidecarNewTabPage onPick={vi.fn()} />);
    expect(newTab).toContain(">New Tab<");
    for (const label of ["File Explorer", "Terminal", "Changes", "Memory Recall", "Subagents"]) {
      expect(newTab).toContain(`>${label}<`);
    }
  });

  it("renders open tabs with Close buttons and the + menu trigger once at least one tab is open", () => {
    let tabs = updateFileTabs(emptyFileTabs(), { type: "browse" });
    tabs = updateFileTabs(tabs, {
      type: "terminal",
      target: { kind: "relay" },
      label: "Relay",
    });
    const strip = renderToStaticMarkup(
      <ChatSidecarStrip
        projectFiles={false}
        tabs={tabs}
        onAction={vi.fn()}
        onChooseNew={vi.fn()}
      />,
    );
    expect(strip).toContain('aria-label="Sidecar tabs"');
    expect(strip).toContain(">Explorer<");
    expect(strip).toContain('aria-label="Close Explorer"');
    expect(strip).toContain(">Terminal<");
    expect(strip).toContain('aria-label="Close Terminal"');
    expect(strip).toContain('aria-label="Open sidecar tab"');
    expect(strip).toContain('aria-haspopup="menu"');
  });

  it("maps keyboard shortcuts and new-tab choices cleanly", () => {
    const entries = [{ id: 1 }, { id: 2 }];
    expect(sidecarRowKey("Delete", false, 1, entries)).toEqual({ type: "close", id: 1 });
    expect(sidecarRowKey("ArrowRight", true, 1, entries)).toEqual({ type: "move", id: 1, to: 1 });
    expect(sidecarRowKey("ArrowLeft", true, 2, entries)).toEqual({ type: "move", id: 2, to: 0 });
    expect(sidecarRowKey("ArrowLeft", true, 1, entries)).toEqual({ type: "none" });
    expect(sidecarRowKey("ArrowRight", true, 2, entries)).toEqual({ type: "none" });
    expect(sidecarRowKey("ArrowRight", false, 1, entries)).toBeUndefined();
    expect(sidecarRowKey("Delete", false, null, entries)).toBeUndefined();
    expect(sidecarRowKey("ArrowRight", true, 99, entries)).toBeUndefined();

    expect(sidecarChoiceAction("explorer", undefined)).toEqual({ type: "browse" });
    expect(sidecarChoiceAction("changes", undefined)).toEqual({ type: "changes" });
    expect(sidecarChoiceAction("recall", undefined)).toEqual({ type: "recall" });
    expect(sidecarChoiceAction("subagents", undefined)).toEqual({ type: "subagents" });
    expect(sidecarChoiceAction("terminal", { target: { kind: "relay" }, label: "Relay" })).toEqual({
      type: "terminal",
      target: { kind: "relay" },
      label: "Relay",
    });
    expect(sidecarChoiceAction("terminal", undefined)).toEqual({
      type: "terminal",
      target: null,
      label: "Chat",
    });
  });

  it("offers Campaign Home first on the New Tab page and in the strip, only for a campaign's chat", () => {
    const order = (html: string, labels: string[]) => labels.map((label) => html.indexOf(label));
    const labels = ["Campaign Home", "File Explorer", "Terminal", "Changes", "Memory Recall"];
    const page = renderToStaticMarkup(
      <SidecarNewTabPage onPick={vi.fn()} choices={sidecarChoicesFor(false, true)} />,
    );
    const at = order(
      page,
      labels.map((label) => `>${label}<`),
    );
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // Outside a campaign the page lists what it always did.
    const plain = renderToStaticMarkup(
      <SidecarNewTabPage onPick={vi.fn()} choices={sidecarChoicesFor(false, false)} />,
    );
    expect(plain).not.toContain("Campaign Home");
    expect(sidecarChoiceAction("campaign-home", undefined)).toEqual({ type: "campaign-home" });

    const tabs = updateFileTabs(emptyFileTabs(), { type: "campaign-home" });
    const strip = renderToStaticMarkup(
      <ChatSidecarStrip projectFiles tabs={tabs} onAction={vi.fn()} onChooseNew={vi.fn()} />,
    );
    expect(strip).toContain(">Campaign Home<");
    expect(strip).toContain('aria-label="Close Campaign Home"');
  });

  it("clamps sidecar split ratios within minimum pane bounds", () => {
    expect(clampSidecarRatio(Number.NaN, 1000)).toBe(DEFAULT_SIDECAR_RATIO);
    expect(clampSidecarRatio(0.44, 0)).toBe(0.44);
    expect(clampSidecarRatio(0.05, 1000)).toBe(0.22);
    expect(clampSidecarRatio(0.95, 1000)).toBe(0.78);
    expect(clampSidecarRatio(0.5, 1000)).toBe(0.5);
  });
});
