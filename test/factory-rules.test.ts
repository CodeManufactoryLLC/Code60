import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FACTORY_METHODS } from "../src/bridge/index.js";
import {
  FACTORY_PLUGIN,
  MCP_SPEC_TOOL_DEFINITIONS,
  TOOL_CAPABILITIES,
} from "../src/contracts/index.js";

const security = readFileSync(new URL("../SECURITY.md", import.meta.url), "utf8");

describe("Project Factory rules", () => {
  it("states SEC-2.3.1 and SEC-2.3.2, each on one line", () => {
    for (const id of ["SEC-2.3.1", "SEC-2.3.2"])
      expect(security.split("\n").filter((line) => line.startsWith(`- \`${id}\` `))).toHaveLength(
        1,
      );
  });

  it("is off by default and has no agent tool (SEC-2.3.1)", () => {
    expect(FACTORY_PLUGIN.defaultEnabled).toBe(false);
    expect(FACTORY_PLUGIN.capability.agentAccess).toBe("human-only");
    const agentTools = Object.entries(TOOL_CAPABILITIES).filter(
      ([name, capability]) => name.includes("factory") || capability === "factory",
    );
    expect(agentTools).toEqual([]);
    // The page reaches three methods; none of them approves a spec step.
    expect(Object.keys(FACTORY_METHODS)).toEqual(["get", "setEnabled", "startSpec"]);
  });

  it("gives chats no spec tool that approves a step or queues a task (SEC-2.3.2)", () => {
    expect(MCP_SPEC_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      "code60_create_spec",
      "code60_list_specs",
      "code60_read_spec",
      "code60_update_spec",
    ]);
  });
});
