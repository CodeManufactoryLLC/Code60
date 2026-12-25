import { expect, it } from "vitest";
import { mcpNoProjectOpen, mcpWorkspaceFailure } from "./mcp-workspace.js";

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

it("asks for a project only once the targets show there is none", () => {
  const user = { address: { scope: "user" }, label: "User" };
  const project = { address: { scope: "project", targetId: "p1" }, label: "alpha" };
  const targets = (...list: unknown[]) =>
    ({ targets: list, templates: [], unavailableProjects: 0 }) as unknown as Parameters<
      typeof mcpNoProjectOpen
    >[1];
  expect(mcpNoProjectOpen("project", undefined)).toBe(false);
  expect(mcpNoProjectOpen("project", targets(user))).toBe(true);
  expect(mcpNoProjectOpen("project", targets(user, project))).toBe(false);
  expect(mcpNoProjectOpen("user", targets(user))).toBe(false);
});
