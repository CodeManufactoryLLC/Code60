import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OpenSpecChange, OpenSpecOverview } from "../../../bridge/index.js";
import {
  formatDay,
  keyed,
  openSpecCounts,
  openSpecItems,
  selectedItem,
  taskProgress,
} from "./openspec-model.js";
import { ChangeDetails, type Markdown, SpecDetails } from "./openspec-page.js";

const markdown: Markdown = (text) => <div className="md">{text}</div>;
const requirement = (name: string) => ({
  name,
  text: "The system SHALL work.",
  scenarios: [{ name: "Works", body: "- **WHEN** used" }],
});
const change: OpenSpecChange = {
  name: "add-two-factor",
  archived: false,
  proposal: "## Why",
  design: null,
  tasks: {
    done: 1,
    total: 2,
    tasks: [
      { number: "1.1", text: "Store the secret", done: true, section: "1. Backend" },
      { number: null, text: "Write help", done: false, section: "2. Docs" },
    ],
  },
  deltas: [
    {
      capability: "auth",
      markdown: "",
      document: {
        title: "",
        preamble: "",
        requirements: [],
        deltas: [
          { operation: "added", requirements: [requirement("One-time codes")], text: "" },
          { operation: "renamed", requirements: [], text: "- FROM: Plans" },
        ],
      },
    },
  ],
  skipped: ["design.md"],
};

describe("OpenSpec details", () => {
  it("shows a change's documents as equal tabs and groups its spec changes by operation", () => {
    const html = renderToStaticMarkup(<ChangeDetails change={change} markdown={markdown} />);
    // The list beside the details shows the name and progress, so they are not repeated.
    expect(html).toContain('<h2 class="cds--visually-hidden">add-two-factor</h2>');
    expect(html).not.toContain("1 of 2 tasks done");
    expect(html).toContain("Too large to show here: design.md. Open them in an editor.");
    expect([...html.matchAll(/role="tab"[^>]*>(?:<[^>]+>)*([^<]+)/g)].map((m) => m[1])).toEqual([
      "Proposal",
      "Tasks",
      "Spec changes",
    ]);
    expect(html).not.toContain(">Design<");
    expect(html).toContain('<h4 class="openspec-delta-heading">Added requirements</h4>');
    expect(html).toContain('<h5 class="openspec-requirement-name">One-time codes</h5>');
    expect(html).toContain('<h4 class="openspec-delta-heading">Renamed requirements</h4>');
    expect(html).not.toContain("cds--tag");
  });

  it("says when a change has nothing to show yet", () => {
    const html = renderToStaticMarkup(
      <ChangeDetails
        change={{ ...change, proposal: null, tasks: null, deltas: [], skipped: [] }}
        markdown={markdown}
      />,
    );
    expect(html).toContain("This change has no proposal, design, tasks or spec changes yet.");
  });

  it("shows a spec's requirements and scenarios", () => {
    const html = renderToStaticMarkup(
      <SpecDetails
        spec={{
          name: "auth",
          markdown: "",
          document: {
            title: "auth Specification",
            preamble: "## Purpose",
            requirements: [requirement("Sign in")],
            deltas: [],
          },
        }}
        markdown={markdown}
      />,
    );
    expect(html).toContain('<h2 class="cds--visually-hidden">auth Specification</h2>');
    expect(html).toContain('<div class="md">## Purpose</div>');
    expect(html).toContain('<h3 class="openspec-requirement-name">Sign in</h3>');
    expect(html).toContain('<p class="openspec-scenario-name">Scenario: Works</p>');
  });
});

describe("OpenSpec model", () => {
  const overview: OpenSpecOverview = {
    found: true,
    changes: [{ name: "a", done: 1, total: 1, modified: "", capabilities: [] }],
    archived: [
      { name: "2026-11-02-b", modified: "" },
      { name: "odd", modified: "" },
    ],
    specs: [{ name: "auth", title: "Auth", requirements: 1 }],
    truncated: false,
  };

  it("describes each list's items and keeps the chosen one while it is listed", () => {
    expect(openSpecItems(overview, "changes")).toEqual([
      { name: "a", label: "a", detail: "1 of 1 tasks done" },
    ]);
    expect(openSpecItems(overview, "specs")).toEqual([
      { name: "auth", label: "auth", detail: "1 requirement" },
    ]);
    // An archived change shows its name once, with the day it was archived spelled out.
    expect(openSpecItems(overview, "archive")).toEqual([
      { name: "2026-11-02-b", label: "b", detail: "Archived November 2nd, 2026" },
      { name: "odd", label: "odd", detail: "Archived" },
    ]);
    const items = openSpecItems(overview, "archive");
    expect(selectedItem(items, "odd")?.name).toBe("odd");
    expect(selectedItem(items, "gone")?.name).toBe("2026-11-02-b");
    expect(selectedItem([], undefined)).toBeUndefined();
    expect(taskProgress({ done: 0, total: 0 })).toBe("No tasks");
    expect(keyed(["a", "b", "a"], (name) => name).map(({ key }) => key)).toEqual(["a", "b", "a#1"]);
  });

  it("adds up every folder's changes, specs and archived changes", () => {
    expect(openSpecCounts([overview, overview])).toEqual({ changes: 2, specs: 2, archive: 4 });
    expect(openSpecCounts([])).toEqual({ changes: 0, specs: 0, archive: 0 });
  });

  it("spells out archive days and refuses ones that are not dates", () => {
    expect(
      ["2026-01-01", "2026-02-22", "2026-03-23", "2026-04-11", "2026-05-12", "2026-06-13"].map(
        formatDay,
      ),
    ).toEqual([
      "January 1st, 2026",
      "February 22nd, 2026",
      "March 23rd, 2026",
      "April 11th, 2026",
      "May 12th, 2026",
      "June 13th, 2026",
    ]);
    expect(formatDay("2026-12-31")).toBe("December 31st, 2026");
    for (const bad of ["2026-13-01", "2026-00-10", "2026-01-00", "2026-01-32", "soon"])
      expect(formatDay(bad)).toBeNull();
    expect(
      openSpecItems({ ...overview, archived: [{ name: "2026-13-01-x", modified: "" }] }, "archive"),
    ).toEqual([{ name: "2026-13-01-x", label: "2026-13-01-x", detail: "Archived" }]);
  });
});
