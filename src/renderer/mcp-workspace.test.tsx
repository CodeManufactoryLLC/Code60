import { expect, it } from "vitest";
import { mcpWorkspaceFailure } from "./mcp-workspace.js";

it("classifies MCP configuration workspace failures without collapsing unsafe into unavailable", () => {
  const failures = [
    "MCP configuration conflict",
    "MCP configuration recovery-required",
    "MCP configuration invalid",
    "MCP configuration storage-limit",
    "MCP configuration unsafe",
    "MCP configuration unavailable",
  ].map((text) => mcpWorkspaceFailure(new Error(text)));
  expect(new Set(failures).size).toBe(failures.length);
  expect(failures[4]).toContain("unsafe");
  expect(failures[5]).toContain("unavailable");
  expect(mcpWorkspaceFailure("unexpected")).toBe(failures[5]);
});
