import { expect, it } from "vitest";
import { mcpServersFailure } from "./mcp-servers.js";

it("names each MCP configuration failure in one short line, without internal codes", () => {
  const failures = [
    "MCP configuration conflict",
    "MCP configuration recovery-required",
    "MCP configuration storage-limit",
    "MCP configuration invalid",
    "MCP configuration unsafe",
    "MCP configuration unavailable",
  ].map((text) => mcpServersFailure(new Error(text)));
  expect(new Set(failures).size).toBe(failures.length);
  expect(failures[4]).toBe("Configuration storage is unsafe.");
  for (const failure of failures) expect(failure).not.toMatch(/MCP_[A-Z_]+/);
  expect(mcpServersFailure("unexpected")).toBe(failures[5]);
});
