import { expect, it } from "vitest";
import { credentialRequestSchema } from "./credential-protocol.js";

const account = "a".repeat(64);

it("accepts MCP addresses and only the fixed OpenRouter provider address", () => {
  const ok = (service: string) =>
    credentialRequestSchema.safeParse({ action: "get", service, account }).success;
  expect(ok(`code60.mcp.${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`)).toBe(true);
  expect(ok("code60.provider.openrouter")).toBe(true);
  expect(ok("code60.provider.anthropic")).toBe(false);
  expect(ok("code60.provider.openrouter.extra")).toBe(false);
  expect(ok("other.provider.openrouter")).toBe(false);
});
