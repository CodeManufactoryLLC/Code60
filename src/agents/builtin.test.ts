import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { BUILTIN_AGENT_COMMAND, resolveBuiltinCommand } from "./builtin.js";

it("passes ordinary launch commands through unchanged", () => {
  const command = ["npx", "-y", "@agentclientprotocol/codex-acp"] as const;
  expect(resolveBuiltinCommand(command)).toBe(command);
});

it("runs the bundled Code60 Agent with this process's own Node", () => {
  const resolved = resolveBuiltinCommand([BUILTIN_AGENT_COMMAND, "--version"]);
  expect(resolved[0]).toBe(process.execPath);
  expect(resolved.at(-1)).toBe("--version");
  const entry = resolved.at(-2) ?? "";
  expect(entry).toMatch(/[/\\]commuter[/\\]index\.(?:js|ts)$/);
  expect(existsSync(entry)).toBe(true);
});
