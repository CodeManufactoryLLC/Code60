import { describe, expect, it } from "vitest";
import { knowledgeReportSchema } from "../bridge/index.js";
import { emptyFileTabs, updateFileTabs } from "./file-tabs.js";
import { panelReport } from "./knowledge-report.js";

describe("knowledge panel reports", () => {
  it("summarizes tab kinds and selection within the bridge contract", () => {
    // The chat's views are reported as tabs: Changes, Explorer and Memory Recall always.
    expect(panelReport(emptyFileTabs())).toEqual({
      tabs: [
        { id: 1, kind: "changes" },
        { id: 2, kind: "explorer" },
        { id: 3, kind: "recall" },
      ],
      selected: null,
      incomplete: false,
    });
    let tabs = updateFileTabs(emptyFileTabs(), { type: "browse" });
    expect(panelReport(tabs).selected).toBe(2);
    tabs = updateFileTabs(tabs, { type: "file", path: "src/a.ts" });
    expect(panelReport(tabs).selected).toBe(tabs.active);
    tabs = updateFileTabs(tabs, { type: "terminal", target: { kind: "relay" }, label: "Relay" });
    expect(panelReport(tabs).selected).toBe(4);
    tabs = updateFileTabs(tabs, { type: "recall" });
    const report = panelReport(tabs);
    expect(report.tabs.map((tab) => tab.kind)).toEqual([
      "changes",
      "explorer",
      "recall",
      "terminal",
      "file",
    ]);
    expect(report.selected).toBe(3);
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
    expect(omitted.tabs.map((tab) => tab.kind)).toEqual(["changes", "explorer", "recall"]);
    expect(omitted).toMatchObject({ selected: null, incomplete: true });
    for (let index = 0; index < 140; index++)
      tabs = updateFileTabs(tabs, { type: "file", path: `f${index}.ts` });
    const capped = panelReport(tabs);
    expect(capped.tabs.length).toBeLessThanOrEqual(128);
    expect(capped.incomplete).toBe(true);
  });
});
