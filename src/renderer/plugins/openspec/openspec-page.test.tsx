import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OpenSpecChange, OpenSpecOverview } from "../../../bridge/index.js";
import { keyed, openSpecItems, selectedItem, taskProgress } from "./openspec-model.js";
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
  it("shows a change's documents as tabs, its task progress and its spec changes", () => {
    const html = renderToStaticMarkup(<ChangeDetails change={change} markdown={markdown} />);
    expect(html).toContain(">add-two-factor</h2>");
    expect(html).toContain("1 of 2 tasks done");
    expect(html).toContain("Too large to show here: design.md. Open them in an editor.");
    expect([...html.matchAll(/role="tab"[^>]*>(?:<[^>]+>)*([^<]+)/g)].map((m) => m[1])).toEqual([
      "Proposal",
      "Tasks",
      "Spec changes",
    ]);
    expect(html).not.toContain(">Design<");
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
    expect(html).toContain(">auth Specification</h2>");
    expect(html).toContain('<div class="md">## Purpose</div>');
    expect(html).toContain("Sign in</h4>");
    expect(html).toContain("<h5>Scenario: Works</h5>");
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
      { name: "a", detail: "1 of 1 tasks done" },
    ]);
    expect(openSpecItems(overview, "specs")).toEqual([{ name: "auth", detail: "1 requirement" }]);
    expect(openSpecItems(overview, "archive")).toEqual([
      { name: "2026-11-02-b", detail: "2026-11-02" },
      { name: "odd", detail: "Archived" },
    ]);
    const items = openSpecItems(overview, "archive");
    expect(selectedItem(items, "odd")?.name).toBe("odd");
    expect(selectedItem(items, "gone")?.name).toBe("2026-11-02-b");
    expect(selectedItem([], undefined)).toBeUndefined();
    expect(taskProgress({ done: 0, total: 0 })).toBe("No tasks");
    expect(keyed(["a", "b", "a"], (name) => name).map(({ key }) => key)).toEqual(["a", "b", "a#1"]);
  });
});
