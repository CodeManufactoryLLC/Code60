import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FolderFacts, GIT_NONE, GIT_READY } from "./folder-facts.js";

describe("FolderFacts", () => {
  it("states Git, sandbox and MCP facts in plain words without auto-approve status", () => {
    const html = renderToStaticMarkup(<FolderFacts git={GIT_READY} hasMcpConfig />);
    expect(html).toContain("<dt>Git</dt><dd>Yes</dd>");
    expect(html).toContain("<dt>Sandbox</dt><dd>None</dd>");
    expect(html).toContain("<dt>MCP config</dt><dd>Found</dd>");
    expect(html).not.toContain("Auto-approve");
    expect(html).not.toContain("Git isolation");
    expect(html).not.toContain("Execution boundary");
  });

  it("omits the MCP row when no .mcp.json exists and shows the in-place Git warning", () => {
    const html = renderToStaticMarkup(<FolderFacts git={GIT_NONE} hasMcpConfig={false} />);
    expect(html).toContain("No: edits files in place");
    expect(html).not.toContain("MCP config");
  });

  it("renders leading rows first", () => {
    const html = renderToStaticMarkup(
      <FolderFacts git={GIT_READY} hasMcpConfig={false} leading={<div>Folder row</div>} />,
    );
    expect(html.indexOf("Folder row")).toBeLessThan(html.indexOf("Git"));
  });
});
