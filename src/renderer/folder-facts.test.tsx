import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FolderFacts, GIT_NONE, GIT_READY } from "./folder-facts.js";

describe("FolderFacts", () => {
  it("states Git, sandbox and MCP facts in plain words without auto-approve status", () => {
    const html = renderToStaticMarkup(<FolderFacts git={GIT_READY} hasMcpConfig />);
    expect(html).toContain("Repository: changes stay in isolated worktrees");
    expect(html).toContain("None. Agents run with your OS user permissions.");
    expect(html).toContain("Found. Its servers stay off until you approve them in MCP Servers.");
    expect(html).not.toContain("Auto-approve");
    expect(html).not.toContain("Git isolation");
    expect(html).not.toContain("Execution boundary");
  });

  it("omits the MCP row when no .mcp.json exists and shows the in-place Git warning", () => {
    const html = renderToStaticMarkup(<FolderFacts git={GIT_NONE} hasMcpConfig={false} />);
    expect(html).toContain("Not a repository: agents edit these files in place");
    expect(html).not.toContain(".mcp.json");
  });

  it("renders leading rows first", () => {
    const html = renderToStaticMarkup(
      <FolderFacts git={GIT_READY} hasMcpConfig={false} leading={<div>Folder row</div>} />,
    );
    expect(html.indexOf("Folder row")).toBeLessThan(html.indexOf("Git"));
  });
});
