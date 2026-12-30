import { describe, expect, expectTypeOf, it } from "vitest";
// Imported through the index on purpose: the index re-exports the table, and the table must
// still load when the index is the first module evaluated.
import {
  type McpTargetAddress,
  OPERATIONS,
  type OperationArgument,
  type OperationHandlers,
  type OperationInput,
  type OperationResult,
  operationNames,
  operationRequestSchema,
  SERVER_OPERATIONS,
} from "./index.js";

const parse = (name: keyof typeof OPERATIONS, value: unknown) => OPERATIONS[name].parse(value);

describe("operation table", () => {
  it("names every operation with a stable kebab-case wire name the gateway accepts", () => {
    expect(operationNames.length).toBeGreaterThan(120);
    for (const name of operationNames) {
      expect(name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(
        operationRequestSchema.safeParse({
          id: "11111111-1111-4111-8111-111111111111",
          operation: name,
        }).success,
        name,
      ).toBe(true);
    }
    for (const name of SERVER_OPERATIONS) expect(operationNames).toContain(name);
  });

  it("keeps private progress out of request-receipt replay, and only it", () => {
    expect(operationNames.filter((name) => !OPERATIONS[name].replay).sort()).toEqual(
      [
        "dev-telemetry-ingest",
        "internet-access",
        "internet-approval",
        "mcp-authentication",
        "setup-codex-read",
        "setup-provider-read",
        "setup-provider-submit",
        "terminal-resize",
        "terminal-write",
        "web-server-code",
      ].sort(),
    );
  });

  it("rejects values for value-less operations with their established messages", () => {
    expect(parse("mcp-targets", undefined)).toBeUndefined();
    expect(() => parse("mcp-targets", {})).toThrow("Invalid MCP management request.");
    expect(() => parse("mcp-targets", null)).toThrow("Invalid MCP management request.");
    expect(() => parse("terminal-list", 1)).toThrow("Invalid terminal list request.");
    expect(() => parse("stop-all", null)).toThrow("Invalid request");
    expect(() => parse("memory-snapshot", {})).toThrow("Invalid request");
    expect(parse("github-repositories", null)).toBeUndefined();
    expect(() => parse("github-repositories", {})).toThrow("Invalid GitHub repositories request.");
  });

  it("ignores values where operations always have, and passes unchecked values through", () => {
    expect(parse("snapshot", { anything: true })).toBeUndefined();
    expect(parse("codebase-index-add", "folder")).toBeUndefined();
    const request = { action: "list" };
    expect(parse("automation", request)).toBe(request);
  });

  it("checks a database-scoped envelope before the request inside it", () => {
    expect(parse("folder", { databaseEpoch: 3 })).toEqual({
      request: undefined,
      databaseEpoch: 3,
    });
    expect(() => parse("folder", { request: "x", databaseEpoch: 3 })).toThrow("Invalid request");
    expect(() => parse("folder", { request: "x", databaseEpoch: -1 })).toThrow();
    expect(() => parse("folder", { request: "x", databaseEpoch: -1 })).not.toThrow(
      "Invalid request",
    );
    expect(() => parse("folder", { request: undefined, extra: 1 })).toThrow();
  });

  it("types inputs, parsed arguments, results and handlers from the table", () => {
    expectTypeOf<OperationInput<"mcp-read">>().toEqualTypeOf<McpTargetAddress>();
    expectTypeOf<OperationArgument<"mcp-read">>().toEqualTypeOf<McpTargetAddress>();
    expectTypeOf<OperationResult<"diff-read">>().toEqualTypeOf<string>();
    expectTypeOf<OperationInput<"mcp-targets">>().toEqualTypeOf<undefined>();

    // @ts-expect-error every operation needs a handler
    const missing: OperationHandlers = {};
    const wrongResult: Pick<OperationHandlers, "diff-read"> = {
      // @ts-expect-error a handler must resolve with its operation's result type
      "diff-read": () => 42,
    };
    expect([missing, wrongResult]).toHaveLength(2);
  });
});
