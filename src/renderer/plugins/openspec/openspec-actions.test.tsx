import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { changeNameProblem, cliNote, ValidationResults } from "./openspec-actions.js";

describe("OpenSpec command actions", () => {
  it("explains a missing command or a different major version", () => {
    expect(cliNote(undefined)).toBeNull();
    expect(cliNote({ installed: true, version: "1.20.0", tested: "1.14.2" })).toBeNull();
    expect(cliNote({ installed: false, version: null, tested: "1.14.2" })).toContain(
      "npm install -g @fission-ai/openspec",
    );
    expect(cliNote({ installed: true, version: "2.3.0", tested: "1.14.2" })).toBe(
      "OpenSpec 2.3.0 is installed. Code60 was tested with 1.14.2, so some results may not show correctly.",
    );
    expect(cliNote({ installed: true, version: null, tested: "1.14.2" })).toContain(
      "OpenSpec of an unknown version is installed.",
    );
  });

  it("checks new change names as OpenSpec does", () => {
    expect(changeNameProblem("", [])).toBe("Enter a name");
    expect(changeNameProblem("Add Login", [])).toContain("Use lowercase letters");
    expect(changeNameProblem("add--login", [])).toContain("single dashes");
    expect(changeNameProblem("-add", [])).toContain("single dashes");
    expect(changeNameProblem("a".repeat(101), [])).toBe("Use at most 100 characters");
    expect(changeNameProblem("add-login", ["add-login"])).toBe(
      "A change with this name already exists",
    );
    expect(changeNameProblem("add-login-2", ["add-login"])).toBeUndefined();
  });

  it("summarizes validation, listing items with errors first", () => {
    const html = (items: Parameters<typeof ValidationResults>[0]["result"]["items"]) =>
      renderToStaticMarkup(<ValidationResults result={{ items }} onClose={() => {}} />);
    expect(html([])).toContain("OpenSpec found nothing to validate.");
    expect(html([{ id: "a", type: "spec", valid: true, issues: [] }])).toContain(
      "All 1 checked item is valid.",
    );
    const failed = html([
      {
        id: "auth",
        type: "spec",
        valid: true,
        issues: [{ level: "warning", path: "", message: "Purpose is brief" }],
      },
      {
        id: "add-login",
        type: "change",
        valid: false,
        issues: [{ level: "error", path: "auth/spec.md", message: "Needs a scenario" }],
      },
    ]);
    expect(failed).toContain("1 of 2 checked items has errors.");
    expect(failed.indexOf("<h3>add-login")).toBeLessThan(failed.indexOf("<h3>auth"));
    expect(failed).toContain("Error</span><code>auth/spec.md</code> Needs a scenario");
    expect(failed).toContain("Warning</span> Purpose is brief");
  });
});
