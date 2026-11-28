import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GitReadinessNotice } from "./git-setup.js";

describe("GitReadinessNotice", () => {
  it("shows platform install commands and actionable Check again when Git is missing", () => {
    const html = renderToStaticMarkup(
      <GitReadinessNotice
        state={{ status: "missing", message: "Git is not installed." }}
        onSetup={() => {}}
        onCheck={() => {}}
      />,
    );
    expect(html).toContain("xcode-select --install");
    expect(html).toContain("sudo apt install git");
    expect(html).toContain(">Check again<");
    expect(html).not.toContain(">Set up Git<");
  });

  it("shows Set up Git with concise guidance when repository needs initialization", () => {
    const html = renderToStaticMarkup(
      <GitReadinessNotice
        state={{ status: "not_repository", message: "This folder is not a Git repository." }}
        onSetup={() => {}}
        onCheck={() => {}}
      />,
    );
    expect(html).toContain("Set up Git to enable workers and change review");
    expect(html).toContain("This folder is not a Git repository.");
    expect(html).not.toContain("Ask the assistant to initialize Git");
    expect(html).toContain(">Set up Git<");
  });
});
