import { describe, expect, it } from "vitest";
import { SPEC_FILE_FORMAT, specFileMarkdown, specFilePath } from "./spec-file.js";
import { type Spec, specSchema } from "./specs.js";

const at = "2026-12-17T09:30:00.000Z";
const approved = { status: "approved", approvedAt: at } as const;

/** A whole spec, approved by Relay, checked against the stored schema so it stays realistic. */
const approvedSpec = (): Spec =>
  specSchema.parse({
    id: "3f9a2c4e-8b1d-4e6f-9a0b-1c2d3e4f5a6b",
    title: "Metered billing",
    intent: "Bill each workspace for what it uses,\r\nnot a flat fee.\r\n\r\n",
    requirements: [
      {
        id: "REQ-1",
        title: "Record usage",
        section: "Usage",
        text: "When a run ends, the app shall record its tokens against the workspace.",
      },
      {
        id: "REQ-2",
        title: "Monthly invoice",
        section: "Billing",
        text: "When a month closes, the app shall send one invoice per workspace.",
        dependsOn: ["REQ-1"],
      },
      {
        id: "REQ-3",
        title: "Usage export",
        section: "Usage",
        text: "Where a person asks, the app shall export usage as CSV.",
        state: "draft",
      },
      {
        id: "REQ-4",
        title: "Flat plans",
        section: "Billing",
        text: "The app shall keep flat plans.",
        state: "retired",
      },
    ],
    design: {
      summary: "Usage is written once per run and summed at month end.",
      sections: [
        {
          title: "Usage table",
          requirementIds: ["REQ-1", "REQ-3"],
          body: "\n\nOne row per run:\n\n```sql\nCREATE TABLE usage (run TEXT, tokens INTEGER);\n```\n",
        },
        { title: "Open points", requirementIds: [], body: "  " },
      ],
    },
    plan: {
      stages: [
        {
          name: "Record",
          tasks: [
            {
              id: "T1",
              title: "Usage table",
              lane: "Lane A",
              requirementIds: ["REQ-1"],
              needs: [],
              details: "Add the table and write a row when a run ends.",
            },
          ],
        },
        {
          name: "Bill",
          tasks: [
            {
              id: "T2",
              title: "Invoices",
              lane: "Lane A",
              requirementIds: ["REQ-2"],
              needs: ["T1"],
              details: "",
            },
          ],
        },
      ],
    },
    steps: {
      intent: approved,
      requirements: { ...approved, approvedBy: { kind: "agent", role: "relay" } },
      design: approved,
      plan: approved,
    },
    context: [
      {
        id: "0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d",
        kind: "note",
        title: "Pricing call",
        text: "Customer Acme pays 2 cents per 1k tokens.",
        addedAt: at,
        updatedAt: at,
      },
      {
        id: "1c7d2e3f-4051-4b6c-9d7e-8f9a0b1c2d3e",
        kind: "file",
        path: "docs/pricing.md",
        text: "Secret discount table.",
        copiedAt: at,
        addedAt: at,
      },
      {
        id: "2d8e3f40-5162-4c7d-8e9f-9a0b1c2d3e4f",
        kind: "link",
        url: "https://example.com/billing?plan=metered",
        label: "Billing [draft]",
        addedAt: at,
      },
    ],
    revision: 7,
    createdAt: at,
    updatedAt: at,
  });

describe("spec files", () => {
  it("names each file by the spec's id alone, under .code60/specs", () => {
    expect(specFilePath("3f9a2c4e-8b1d-4e6f-9a0b-1c2d3e4f5a6b")).toBe(
      ".code60/specs/3f9a2c4e-8b1d-4e6f-9a0b-1c2d3e4f5a6b.md",
    );
  });

  it("writes an approved spec as the golden file", async () => {
    await expect(specFileMarkdown(approvedSpec())).toMatchFileSnapshot("./spec-file.golden.md");
  });

  it("gives the same text every time for the same spec", () => {
    expect(specFileMarkdown(approvedSpec())).toBe(specFileMarkdown(approvedSpec()));
  });

  it("stamps the format and leaves note and file text in Code60", () => {
    const text = specFileMarkdown(approvedSpec());
    expect(text).toContain(`code60_spec_format: ${SPEC_FILE_FORMAT}\n`);
    expect(text).toContain("- Note: Pricing call\n");
    expect(text).toContain("- File: `docs/pricing.md`\n");
    expect(text).not.toContain("Acme");
    expect(text).not.toContain("Secret discount");
    expect(text).not.toMatch(/\r/);
    expect(text.endsWith("\n") && !text.endsWith("\n\n")).toBe(true);
  });

  it("marks a draft and says which steps are not written", () => {
    const spec: Spec = {
      ...approvedSpec(),
      requirements: [],
      design: null,
      plan: null,
      context: [],
      steps: {
        intent: { status: "draft" },
        requirements: { status: "empty" },
        design: { status: "empty" },
        plan: { status: "empty" },
      },
    };
    const text = specFileMarkdown(spec);
    expect(text).toContain("status: draft\n");
    expect(text).not.toContain("approved_at");
    expect(text).not.toContain("approved_by");
    expect(text).not.toContain("## Context");
    expect(text).toContain("## Requirements\n\nNot written yet.\n");
    expect(text).toContain("## Design\n\nNot written yet.\n");
    expect(text).toContain("## Plan\n\nNot written yet.\n");
  });

  it("names a person as Person, never as the reader", () => {
    const spec = approvedSpec();
    spec.steps.requirements = { ...spec.steps.requirements, approvedBy: { kind: "person" } };
    expect(specFileMarkdown(spec)).toContain('approved_by: "Person"\n');
  });

  it("leaves out approval details the spec does not have", () => {
    const spec = approvedSpec();
    spec.steps.requirements = { status: "approved" };
    const text = specFileMarkdown(spec);
    expect(text).toContain("status: approved\n");
    expect(text).not.toContain("approved_at");
    expect(text).not.toContain("approved_by");
  });

  it("shows single-line fields as typed, without Markdown taking effect", () => {
    const spec = { ...approvedSpec(), title: "Fix *bold* <b> & #1 [link](x)" };
    expect(specFileMarkdown(spec)).toContain("\n# Fix \\*bold\\* \\<b\\> \\& \\#1 \\[link\\](x)\n");
  });

  it("keeps paths and addresses whole when they hold backticks or spaces", () => {
    const spec = approvedSpec();
    spec.context = [
      { ...spec.context[1], kind: "file", path: "docs/`odd` name.md", text: "", copiedAt: at },
      { ...spec.context[2], kind: "link", url: "https://example.com/a b", label: undefined },
    ] as Spec["context"];
    const text = specFileMarkdown(spec);
    expect(text).toContain("- File: ``docs/`odd` name.md``\n");
    expect(text).toContain("- Link: `https://example.com/a b`\n");
  });
});
