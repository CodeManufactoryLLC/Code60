import { expect, it } from "vitest";
import {
  isGithubTool,
  isGithubWriteTool,
  MCP_GITHUB_TOOL_DEFINITIONS,
  parseGithubConnectionAction,
  parseGithubTool,
  parseGithubWriteTool,
} from "./github.js";
import { MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";

it("accepts only the fixed connection actions, and no token (SEC-4.5.2)", () => {
  expect(parseGithubConnectionAction({ action: "status" })).toEqual({ action: "status" });
  expect(parseGithubConnectionAction({ action: "disconnect" })).toEqual({ action: "disconnect" });
  expect(parseGithubConnectionAction({ action: "sign-in", temporary: true })).toEqual({
    action: "sign-in",
    temporary: true,
  });
  expect(parseGithubConnectionAction({ action: "sign-in", container: true })).toEqual({
    action: "sign-in",
    container: true,
  });
  expect(parseGithubConnectionAction({ action: "cancel-sign-in" })).toEqual({
    action: "cancel-sign-in",
  });
  for (const value of [
    undefined,
    { action: "read" },
    { action: "status", token: "abc" },
    { action: "sign-in", token: "abc" },
    { action: "sign-in", container: "yes" },
    { action: "sign-in", container: true, path: "/tmp/sign-in.json" },
    { action: "connect", token: "abc" },
    { action: "connect", token: "abc", temporary: true },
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

const HEAD = "0123456789abcdef0123456789abcdef01234567";
it("turns each change tool's arguments into one change from the fixed list, or refuses them", () => {
  expect(
    parseGithubWriteTool("code60_github_comment", { target: "pull", number: 4, body: " hi " }),
  ).toEqual({ action: "comment", target: "pull", number: 4, body: "hi" });
  expect(
    parseGithubWriteTool("code60_github_merge", { number: 4, method: "squash", head: HEAD }),
  ).toEqual({ action: "merge", number: 4, method: "squash", head: HEAD });
  expect(
    parseGithubWriteTool("code60_github_set_state", { target: "issue", number: 4, state: "open" }),
  ).toEqual({ action: "set-state", target: "issue", number: 4, state: "open" });
  // The tool decides the action; an argument cannot pick another one.
  expect(
    parseGithubWriteTool("code60_github_rerun_failed", {
      number: 4,
      head: HEAD,
      action: "merge",
    }),
  ).toEqual({ action: "rerun-failed", number: 4, head: HEAD });
  for (const [name, args] of [
    ["code60_github_comment", { target: "pull", number: 4, body: "   " }],
    ["code60_github_comment", { target: "pull", number: 4, body: "x".repeat(65_537) }],
    ["code60_github_comment", { target: "repo", number: 4, body: "hi" }],
    ["code60_github_merge", { number: 4, method: "squash" }],
    ["code60_github_merge", { number: 4, method: "fast-forward", head: HEAD }],
    ["code60_github_merge", { number: 4, method: "merge", head: "main" }],
    ["code60_github_set_state", { target: "pull", number: 4, state: "locked" }],
    ["code60_github_rerun_failed", { number: 4, head: HEAD, extra: true }],
    ["code60_github_rerun_failed", ["not", "an", "object"]],
  ] as const)
    expect(() => parseGithubWriteTool(name, args), name).toThrow();
});

it("offers the GitHub tools to project chats and never to Relay, with changes marked", () => {
  const names = MCP_GITHUB_TOOL_DEFINITIONS.map((tool) => tool.name);
  expect(names).toEqual([
    "code60_github_pull_requests",
    "code60_github_issues",
    "code60_github_checks",
    "code60_github_comment",
    "code60_github_merge",
    "code60_github_set_state",
    "code60_github_rerun_failed",
  ]);
  for (const tool of MCP_GITHUB_TOOL_DEFINITIONS) {
    expect(tool.inputSchema.additionalProperties).toBe(false);
    if (isGithubTool(tool.name)) {
      expect(isGithubWriteTool(tool.name)).toBe(false);
      expect(tool.readOnly).toBe(true);
      expect(tool.destructive).toBe(false);
      expect(tool.description).toContain("untrusted");
      continue;
    }
    expect(isGithubWriteTool(tool.name)).toBe(true);
    expect(tool.readOnly).toBe(false);
    // Each tells the agent that Code60, not the agent, asks the user.
    expect(tool.description).toContain("Code60 asks the user in this chat to allow each change");
    expect(tool.description).not.toMatch(/[—·]/);
  }
  expect(
    MCP_GITHUB_TOOL_DEFINITIONS.filter((tool) => tool.destructive).map((tool) => tool.name),
  ).toEqual(["code60_github_merge", "code60_github_set_state"]);
  expect(isGithubTool("code60_browser")).toBe(false);
  const project = mcpToolsForRole("project").map((tool) => tool.name);
  const relay = mcpToolsForRole("relay").map((tool) => tool.name);
  // Every orchestrator gets them (SEC-4.5.7); Relay and Custom Assistants name the project.
  for (const name of names) {
    expect(project).toContain(name);
    expect(relay).toContain(name);
  }
  expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "github")).toHaveLength(7);
  for (const tool of mcpToolsForRole("assistant").filter((entry) => entry.kind === "github"))
    expect(tool.inputSchema.required).toContain("project");
});
