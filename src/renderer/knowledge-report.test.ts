import { describe, expect, it } from "vitest";
import { knowledgeReportSchema } from "../bridge/index.js";
import { emptyFileTabs, updateFileTabs } from "./file-tabs.js";
import { panelReport } from "./knowledge-report.js";

describe("knowledge panel reports", () => {
  it("summarizes open Sidecar tab kinds and selection within the bridge contract", () => {
    expect(panelReport(emptyFileTabs())).toEqual({
      tabs: [],
      selected: null,
      incomplete: false,
    });
    let tabs = updateFileTabs(emptyFileTabs(), { type: "browse" });
    expect(panelReport(tabs).selected).toBe(tabs.active);
    tabs = updateFileTabs(tabs, { type: "file", path: "src/a.ts" });
    expect(panelReport(tabs).selected).toBe(tabs.active);
    tabs = updateFileTabs(tabs, { type: "terminal", target: { kind: "relay" }, label: "Relay" });
    tabs = updateFileTabs(tabs, { type: "terminal", target: { kind: "relay" }, label: "Relay" });
    tabs = updateFileTabs(tabs, { type: "changes" });
    tabs = updateFileTabs(tabs, { type: "recall" });
    const report = panelReport(tabs);
    expect(report.tabs.map((tab) => tab.kind)).toEqual([
      "explorer",
      "file",
      "terminal",
      "terminal",
      "changes",
      "recall",
    ]);
    expect(report.selected).toBe(tabs.active);
    expect(report.incomplete).toBe(false);
    expect(
      knowledgeReportSchema.safeParse({
        renderer: crypto.randomUUID(),
        sequence: 1,
        view: {
          kind: "panel",
          id: crypto.randomUUID(),
          owner: { kind: "relay", conversationId: crypto.randomUUID(), generation: 1 },
          active: true,
          open: true,
          ...report,
        },
      }).success,
    ).toBe(true);
  });

  it("omits unsupported paths and caps large panels as incomplete", () => {
    let tabs = updateFileTabs(emptyFileTabs(), { type: "file", path: "C:/outside" });
    const omitted = panelReport(tabs);
    expect(omitted.tabs).toEqual([]);
    expect(omitted).toMatchObject({ selected: null, incomplete: true });
    for (let index = 0; index < 140; index++)
      tabs = updateFileTabs(tabs, { type: "file", path: `f${index}.ts` });
    const capped = panelReport(tabs);
    expect(capped.tabs.length).toBeLessThanOrEqual(128);
    expect(capped.incomplete).toBe(true);
  });
});
