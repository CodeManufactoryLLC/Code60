import { describe, expect, it, vi } from "vitest";
import {
  MCP_ACTIVITY_TOOL_DEFINITIONS,
  MCP_CONTROL_TOOL_DEFINITIONS,
  MCP_TABLE_TOOL_DEFINITIONS,
  MCP_TABLES,
  MCP_TOOL_DEFINITIONS,
} from "../bridge/index.js";
import { readMcpTool } from "./mcp-tables.js";

describe("Code60 table tools", () => {
  it("advertises command creation as a non-destructive mutation without an overwrite ID", () => {
    const tool = MCP_CONTROL_TOOL_DEFINITIONS.find(
      (entry) => entry.name === "code60_create_command",
    );
    expect(tool).toMatchObject({
      kind: "control",
      readOnly: false,
      destructive: false,
      inputSchema: { required: ["name", "title", "prompt"], additionalProperties: false },
    });
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual([
      "name",
      "title",
      "description",
      "prompt",
    ]);
  });
  it("offers exactly a read and search tool for each UI table", async () => {
    expect(MCP_TABLE_TOOL_DEFINITIONS).toHaveLength(10);
    expect(MCP_TABLE_TOOL_DEFINITIONS.every((tool) => tool.readOnly && !tool.destructive)).toBe(
      true,
    );
    expect(MCP_TOOL_DEFINITIONS).toHaveLength(
      11 +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "github").length +
        MCP_CONTROL_TOOL_DEFINITIONS.length +
        MCP_ACTIVITY_TOOL_DEFINITIONS.length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "codebase").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "incident").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "memory").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "comms").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "schedule").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "state").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "options").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "campaign").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "assistants").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "campaign-rules").length +
        MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "knowledge").length,
    );
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "assistants")).toHaveLength(2);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "campaign-rules")).toHaveLength(2);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "schedule")).toHaveLength(4);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "state")).toHaveLength(1);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "options")).toHaveLength(1);
    // The campaigns plugin's five tools and the host's code60_open_campaign_home.
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "campaign")).toHaveLength(6);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "codebase")).toHaveLength(2);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "browser")).toHaveLength(1);
    expect(new Set(MCP_TOOL_DEFINITIONS.map((tool) => tool.name)).size).toBe(
      MCP_TOOL_DEFINITIONS.length,
    );
    await expect(readMcpTool("code60_list_agents", {}, vi.fn())).rejects.toThrow("Unknown");
    for (const table of MCP_TABLES) {
      for (const action of ["read", "search"]) {
        const reader = vi.fn(async () => [{ id: "1", text: "First row" }]);
        const result = await readMcpTool(
          `code60_${action}_${table}`,
          action === "search" ? { query: "FIRST" } : {},
          reader,
        );
        expect(reader).toHaveBeenCalledWith(table);
        expect(result).toMatchObject({ table, action, total: 1, offset: 0, limit: 50 });
      }
    }
  });

  it("searches full values before clipping and paginates the matches", async () => {
    const reader = async () => [
      { id: "1", text: "unrelated" },
      { id: "2", text: `${"x".repeat(8_100)}needle` },
      { id: "3", text: "NEEDLE" },
    ];
    const clipped = await readMcpTool(
      "code60_search_messages",
      { query: "needle", limit: 1 },
      reader,
    );
    expect(clipped.total).toBe(2);
    expect(clipped.rows[0]?.text).toBe(`${"x".repeat(8_000)}… [truncated]`);
    expect(
      await readMcpTool("code60_search_messages", { query: "needle", offset: 1, limit: 1 }, reader),
    ).toMatchObject({ total: 2, rows: [{ id: "3", text: "NEEDLE" }] });
    expect(await readMcpTool("code60_read_messages", { offset: 50 }, reader)).toMatchObject({
      total: 3,
      rows: [],
    });
  });

  it.each([
    ["code60_delete_sessions", {}],
    ["code60_read_projects", {}],
    ["code60_read_sessions", { query: "anything" }],
    ["code60_read_sessions", { sql: "SELECT * FROM secrets" }],
    ["code60_read_sessions", { path: "/elsewhere" }],
    ["code60_read_sessions", { limit: 101 }],
    ["code60_read_sessions", { limit: 0 }],
    ["code60_read_sessions", { limit: null }],
    ["code60_read_sessions", { offset: -1 }],
    ["code60_read_sessions", { offset: 1.5 }],
    ["code60_read_sessions", { offset: "1" }],
    ["code60_search_sessions", {}],
    ["code60_search_sessions", { query: " " }],
    ["code60_search_sessions", { query: "x".repeat(513) }],
    ["code60_read_sessions", []],
  ])("rejects invalid tool requests without reading tables: %s %j", async (name, args) => {
    const reader = vi.fn(async () => []);
    await expect(readMcpTool(name as string, args, reader)).rejects.toThrow();
    expect(reader).not.toHaveBeenCalled();
  });

  it("reports read failures rather than returning an empty success", async () => {
    await expect(
      readMcpTool("code60_read_messages", {}, async () => {
        throw new Error("Transcript unavailable");
      }),
    ).rejects.toThrow("Transcript unavailable");
  });
});
