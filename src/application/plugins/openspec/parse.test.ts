import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument, parseTasks } from "./parse.js";

const fixture = (...segments: string[]) =>
  readFile(join(process.cwd(), "test", "fixtures", "openspec", "openspec", ...segments), "utf8");

describe("OpenSpec parsing", () => {
  it("reads a main spec's title, purpose, requirements and scenarios", async () => {
    const spec = parseDocument(await fixture("specs", "auth", "spec.md"));
    expect(spec.title).toBe("auth Specification");
    expect(spec.preamble).toContain("How people sign in");
    expect(spec.deltas).toEqual([]);
    expect(spec.requirements.map((requirement) => requirement.name)).toEqual([
      "Sign in",
      "Sign out",
    ]);
    const [signIn] = spec.requirements;
    expect(signIn?.text).toBe(
      "The system SHALL let a user sign in with an email address and a password.",
    );
    expect(signIn?.scenarios.map((scenario) => scenario.name)).toEqual([
      "Correct password",
      "Wrong password",
    ]);
    expect(signIn?.scenarios[0]?.body).toBe(
      "- **WHEN** a user enters the correct password\n- **THEN** they are signed in",
    );
  });

  it("leaves headings in code blocks alone and keeps unknown sections as text", async () => {
    const spec = parseDocument(await fixture("specs", "billing", "spec.md"));
    expect(spec.requirements.map((requirement) => requirement.name)).toEqual(["Plans"]);
    expect(spec.requirements[0]?.scenarios[0]?.body).toContain(
      "### Requirement: Not a requirement",
    );
    expect(spec.preamble).toContain("## Notes\nA section this parser does not know.");
  });

  it("splits a change's spec into ADDED, MODIFIED, REMOVED and RENAMED sections", async () => {
    const delta = parseDocument(
      await fixture("changes", "add-two-factor", "specs", "auth", "spec.md"),
    );
    expect(delta.requirements).toEqual([]);
    expect(
      delta.deltas.map((section) => [
        section.operation,
        section.requirements.map((requirement) => requirement.name),
      ]),
    ).toEqual([
      ["added", ["One-time codes"]],
      ["modified", ["Sign in"]],
      ["removed", ["Remember me"]],
    ]);
    expect(delta.deltas[2]?.requirements[0]?.text).toBe(
      "**Reason**: Replaced by two-factor sign in.",
    );
    const renamed = parseDocument(
      await fixture("changes", "rename-plans", "specs", "billing", "spec.md"),
    );
    expect(renamed.deltas).toEqual([
      {
        operation: "renamed",
        requirements: [],
        text: "- FROM: `### Requirement: Plans`\n- TO: `### Requirement: Subscription plans`",
      },
    ]);
  });

  it("tolerates Windows line endings, scenarios without a requirement and empty files", () => {
    expect(parseDocument("")).toEqual({ title: "", preamble: "", requirements: [], deltas: [] });
    const spec = parseDocument("# T\r\n#### Scenario: Orphan\r\n### Requirement: R\r\nText\r\n");
    expect(spec.title).toBe("T");
    expect(spec.preamble).toBe("#### Scenario: Orphan");
    expect(spec.requirements).toEqual([{ name: "R", text: "Text", scenarios: [] }]);
  });

  it("counts numbered and unnumbered checklist tasks under their sections", async () => {
    const tasks = parseTasks(await fixture("changes", "add-two-factor", "tasks.md"));
    expect(tasks.done).toBe(2);
    expect(tasks.total).toBe(4);
    expect(tasks.tasks).toEqual([
      { number: "1.1", text: "Store the shared secret", done: true, section: "1. Backend" },
      { number: "1.2", text: "Check codes at sign in", done: true, section: "1. Backend" },
      { number: "2.1", text: "Add the code field", done: false, section: "2. Interface" },
      { number: null, text: "Write the help page", done: false, section: "2. Interface" },
    ]);
    expect(parseTasks("```\n- [ ] in code\n```\n* [X] Star task").tasks).toEqual([
      { number: null, text: "Star task", done: true, section: null },
    ]);
  });
});
