import { expect, it } from "vitest";
import {
  isGithubTool,
  MCP_GITHUB_TOOL_DEFINITIONS,
  parseGithubConnectionAction,
  parseGithubTool,
} from "./github.js";
import { MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";

it("accepts only the fixed connection actions with a bounded printable token", () => {
  expect(parseGithubConnectionAction({ action: "status" })).toEqual({ action: "status" });
  expect(parseGithubConnectionAction({ action: "disconnect" })).toEqual({ action: "disconnect" });
  expect(parseGithubConnectionAction({ action: "connect", token: "abc", temporary: true })).toEqual(
    { action: "connect", token: "abc", temporary: true },
  );
  for (const value of [
    undefined,
    { action: "read" },
    { action: "status", token: "abc" },
    { action: "connect" },
    { action: "connect", token: "" },
    { action: "connect", token: "has space" },
    { action: "connect", token: "line\nbreak" },
    { action: "connect", token: "x".repeat(256) },
    { action: "connect", token: "abc", host: "github.example" },
  ])
    expect(() => parseGithubConnectionAction(value)).toThrow();
});

it("validates agent tool arguments", () => {
  expect(parseGithubTool("code60_github_pull_requests", undefined)).toEqual({});
  expect(parseGithubTool("code60_github_issues", { number: 12 })).toEqual({ number: 12 });
  expect(parseGithubTool("code60_github_checks", { ref: "code60/feature-1" })).toEqual({
    ref: "code60/feature-1",
  });
  for (const ref of ["", "..", "a/../b", "/a", "a/", "a?b", "a#b", "a%2Fb", "x".repeat(201)])
    expect(() => parseGithubTool("code60_github_checks", { ref }), ref).toThrow();
  for (const number of [0, -1, 1.5, "1"])
    expect(() => parseGithubTool("code60_github_issues", { number })).toThrow();
});

it("offers the GitHub tools read-only to project chats and never to Relay", () => {
  const names = MCP_GITHUB_TOOL_DEFINITIONS.map((tool) => tool.name);
  expect(names).toEqual([
    "code60_github_pull_requests",
    "code60_github_issues",
    "code60_github_checks",
  ]);
  for (const tool of MCP_GITHUB_TOOL_DEFINITIONS) {
    expect(isGithubTool(tool.name)).toBe(true);
    expect(tool.readOnly).toBe(true);
    expect(tool.destructive).toBe(false);
    expect(tool.description).toContain("untrusted");
    expect(tool.inputSchema.additionalProperties).toBe(false);
  }
  expect(isGithubTool("code60_browser")).toBe(false);
  const project = mcpToolsForRole("project").map((tool) => tool.name);
  const relay = mcpToolsForRole("relay").map((tool) => tool.name);
  for (const name of names) {
    expect(project).toContain(name);
    expect(relay).not.toContain(name);
  }
  expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "github")).toHaveLength(3);
});
