import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPERATING_CONTRACT_CLAUSES,
  LEGACY_ADAPTER_COMMANDS,
  pinnedAdapterCommand,
} from "../contracts/index.js";
import { loadConfig, parseConfig } from "./config.js";
import { UsageError } from "./types.js";

describe("Operating Contract configuration", () => {
  it("accepts the complete clause map under contract.operating and rejects legacy keys", () => {
    const clauses = { ...DEFAULT_OPERATING_CONTRACT_CLAUSES, planning: "Custom planning." };
    expect(
      parseConfig({ prompts: { "contract.operating": clauses } }).prompts["contract.operating"],
    ).toEqual(clauses);
    expect(() =>
      parseConfig({
        prompts: { "contract.operating": "Old custom contract" },
      }),
    ).toThrow(/prompts\.contract\.operating/);
    for (const legacy of ["operatingContract", "handoffSummary", "handoffTurn", "workerUpdates"]) {
      expect(() => parseConfig({ prompts: { [legacy]: "x" } })).toThrow(/unknown key/);
    }
  });

  it("still loads a custom contract that keeps the planning text of plans with Accept", () => {
    const clauses = {
      ...DEFAULT_OPERATING_CONTRACT_CLAUSES,
      role: "Custom role.",
      planning:
        "Use code60_create_plan when the user requests a plan. After saving a draft, end your turn and wait for the human Accept button.",
    };
    expect(
      parseConfig({ prompts: { "contract.operating": clauses } }).prompts["contract.operating"],
    ).toEqual(clauses);
  });

  it("loads a config that still edits removed prompts, and ignores the edits", () => {
    const config = parseConfig({
      prompts: {
        "memory.episodic-instructions": "Extract facts.",
        "plan.accepted.project": "Execute {{planId}}",
        "task.continue": "Go on.",
      },
    });
    expect(config.prompts).not.toHaveProperty("plan.accepted.project");
    expect(config.prompts["task.continue"]).toBe("Go on.");
    expect(config.prompts).not.toHaveProperty("memory.episodic-instructions");
  });

  it("rejects incomplete, empty, or unexpected clauses", () => {
    for (const clauses of [
      { role: "Role only." },
      { ...DEFAULT_OPERATING_CONTRACT_CLAUSES, planning: "" },
      { ...DEFAULT_OPERATING_CONTRACT_CLAUSES, extra: "Not predefined" },
    ])
      expect(() => parseConfig({ prompts: { "contract.operating": clauses } })).toThrow(
        /prompts\.contract\.operating/,
      );
  });
});

describe("dedicated MCP configuration", () => {
  it("rejects legacy server configuration without returning credentials or arbitrary keys", async () => {
    expect(parseConfig({})).not.toHaveProperty("mcpServers");
    const secret = "sensitive-value-must-not-appear";
    for (const mcpServers of [
      {},
      { local: { type: "stdio", command: secret } },
      { [secret]: secret },
    ]) {
      expect(() => parseConfig({ mcpServers })).toThrow(
        "configuration contains unsupported fields",
      );
      try {
        parseConfig({ mcpServers });
      } catch (error) {
        expect(error).toBeInstanceOf(UsageError);
        expect(String(error)).not.toContain(secret);
      }
    }
    await expect(
      loadConfig({ readFile: async () => `{ "mcpServers": "${secret}" broken }` }, {}),
    ).rejects.toThrow(/invalid JSON$/);
  });
});

describe("agent launch commands", () => {
  it("defaults the Claude and Codex adapters to exact pinned releases", () => {
    const { agents } = parseConfig({});
    expect(agents.claude?.command).toEqual([
      "npx",
      "-y",
      "@agentclientprotocol/claude-agent-acp@0.110.1",
    ]);
    expect(agents.codex?.command).toEqual(["npx", "-y", "@agentclientprotocol/codex-acp@2.12.0"]);
  });
  it("migrates saved unpinned standard adapter commands and leaves custom commands alone", () => {
    const { agents } = parseConfig({
      agents: {
        claude: { command: [...LEGACY_ADAPTER_COMMANDS.claude] },
        codex: { command: ["npx", "-y", "@agentclientprotocol/codex-acp@2.0.0"] },
        droid: { command: [...LEGACY_ADAPTER_COMMANDS.codex] },
      },
    });
    expect(agents.claude?.command).toEqual(pinnedAdapterCommand("claude"));
    expect(agents.codex?.command).toEqual(["npx", "-y", "@agentclientprotocol/codex-acp@2.0.0"]);
    expect(agents.droid?.command).toEqual(LEGACY_ADAPTER_COMMANDS.codex);
  });
});

describe("autoContinue", () => {
  it("defaults to 3 automatic continues", () => {
    expect(parseConfig({}).autoContinue).toBe(3);
  });

  it.each([0, 20])("accepts %i", (autoContinue) => {
    expect(parseConfig({ autoContinue }).autoContinue).toBe(autoContinue);
  });

  it.each([-1, 21, 2.5, "3"])("rejects %s with a clear message", (autoContinue) => {
    expect(() => parseConfig({ autoContinue })).toThrow(
      "config: autoContinue must be a whole number from 0 to 20 (0 turns automatic continue off)",
    );
  });
});
