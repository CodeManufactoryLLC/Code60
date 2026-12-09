import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FACTORY_METHODS } from "../src/bridge/index.js";
import {
  FACTORY_BRANCH_PREFIX,
  FACTORY_DEFAULT_SETTINGS,
  FACTORY_LIMITS,
  FACTORY_PLUGIN,
  factorySettingsSchema,
  MCP_SPEC_TOOL_DEFINITIONS,
  TOOL_CAPABILITIES,
} from "../src/contracts/index.js";

const security = readFileSync(new URL("../SECURITY.md", import.meta.url), "utf8");

describe("Project Factory rules", () => {
  it("states each Factory rule that has landed on one line", () => {
    for (const id of ["SEC-2.3.1", "SEC-2.3.2", "SEC-2.3.3", "SEC-2.3.4", "SEC-2.3.7"])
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
    // The page reaches four methods; none of them approves a spec step or starts a build.
    expect(Object.keys(FACTORY_METHODS)).toEqual([
      "get",
      "setEnabled",
      "saveSettings",
      "startSpec",
    ]);
  });

  it("defaults to denying what a build asks for, within fixed limits (SEC-2.3.3, SEC-2.3.4)", () => {
    expect(FACTORY_DEFAULT_SETTINGS.autoApprove).toBe(false);
    for (const [field, limit] of [
      ["maxMinutes", FACTORY_LIMITS.maxMinutes],
      ["maxAttempts", FACTORY_LIMITS.maxAttempts],
    ] as const) {
      // A build always has a limit: neither none nor more than the fixed maximum can be saved.
      for (const value of [0, limit + 1])
        expect(
          factorySettingsSchema.safeParse({ ...FACTORY_DEFAULT_SETTINGS, [field]: value }).success,
        ).toBe(false);
      expect(
        factorySettingsSchema.safeParse({ ...FACTORY_DEFAULT_SETTINGS, [field]: limit }).success,
      ).toBe(true);
    }
  });

  it("builds only on its own branch prefix, which Git accepts as a Code60 branch (SEC-2.3.7)", () => {
    expect(FACTORY_BRANCH_PREFIX).toBe("code60/factory-");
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
