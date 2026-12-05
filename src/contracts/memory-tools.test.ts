import { describe, expect, it } from "vitest";
import { MCP_TOOL_DEFINITIONS, mcpToolsForRole } from "./mcp-tools.js";
import type { MemoryRecord } from "./memory.js";
import {
  isMemoryTool,
  MCP_MEMORY_TOOL_DEFINITIONS,
  MEMORY_TOOL_LIMITS,
  MEMORY_TOOLS,
  memoryToolRecord,
  parseMemoryToolArgs,
} from "./memory-tools.js";

const id = "3f2b8f0e-7a61-4a52-9d58-0d7a3d1f6c11";
const other = "6d1e4b2a-9c83-4f17-8b40-2a5c7e9d1f33";

describe("memory tools", () => {
  it("are offered to every orchestrator role (SEC-1.3.10)", () => {
    const names = (role: Parameters<typeof mcpToolsForRole>[0]) =>
      mcpToolsForRole(role).map((tool) => tool.name);
    for (const tool of MEMORY_TOOLS) {
      expect(names("relay")).toContain(tool);
      expect(names("assistant")).toContain(tool);
      expect(names("project")).toContain(tool);
      expect(isMemoryTool(tool)).toBe(true);
    }
    expect(isMemoryTool("code60_remember_everything")).toBe(false);
    expect(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === "memory")).toHaveLength(
      MEMORY_TOOLS.length,
    );
  });

  it("marks only the writes as writes, and only forgetting as destructive", () => {
    const readOnly = MCP_MEMORY_TOOL_DEFINITIONS.filter((tool) => tool.readOnly).map(
      (tool) => tool.name,
    );
    expect(readOnly).toEqual([
      "code60_search_memories",
      "code60_list_memories",
      "code60_read_memory",
      "code60_memory_status",
    ]);
    expect(
      MCP_MEMORY_TOOL_DEFINITIONS.filter((tool) => tool.destructive).map((t) => t.name),
    ).toEqual(["code60_forget_memory"]);
  });

  it("never accepts a conversation, project or scope from the agent (SEC-1.3.10)", () => {
    for (const tool of MCP_MEMORY_TOOL_DEFINITIONS) {
      expect(tool.inputSchema.additionalProperties).toBe(false);
      for (const field of ["conversationId", "projectId", "scope", "cid", "evidence"])
        expect(Object.keys(tool.inputSchema.properties)).not.toContain(field);
    }
  });

  it("gives an agent no way to pin or unpin a record", () => {
    const update = MCP_MEMORY_TOOL_DEFINITIONS.find((tool) => tool.name === "code60_update_memory");
    expect(Object.keys(update?.inputSchema.properties ?? {})).toEqual(["id", "text"]);
    for (const tool of MCP_MEMORY_TOOL_DEFINITIONS)
      expect(Object.keys(tool.inputSchema.properties)).not.toContain("pinned");
    expect(() =>
      parseMemoryToolArgs("code60_update_memory", {
        id,
        text: "a",
        pinned: true,
      }),
    ).toThrow("Invalid memory request");
  });

  it("accepts a bounded claim and trims it", () => {
    expect(
      parseMemoryToolArgs("code60_remember", {
        type: "semantic",
        text: "  Deploys run from main.  ",
        subject: " deploys ",
      }),
    ).toEqual({
      type: "semantic",
      text: "Deploys run from main.",
      subject: "deploys",
    });
    expect(parseMemoryToolArgs("code60_memory_status", undefined)).toEqual({});
    expect(
      parseMemoryToolArgs("code60_list_memories", {
        type: "lesson",
        cursor: id,
      }),
    ).toEqual({
      type: "lesson",
      cursor: id,
    });
    for (const bad of [
      {},
      { type: "semantic", text: "a" },
      { type: "preference", text: "a", subject: "b" },
      { type: "semantic", text: "   ", subject: "b" },
      {
        type: "semantic",
        text: "a".repeat(MEMORY_TOOL_LIMITS.textChars + 1),
        subject: "b",
      },
      {
        type: "semantic",
        text: "a",
        subject: "b".repeat(MEMORY_TOOL_LIMITS.subjectChars + 1),
      },
      { type: "semantic", text: "a", subject: "b", pinned: true },
      { type: "semantic", text: "a", subject: "b", evidence: "user-stated" },
    ])
      expect(() => parseMemoryToolArgs("code60_remember", bad)).toThrow("Invalid memory request");
    for (const bad of [{}, { id: "not-an-id" }, { id, scope: "global" }])
      expect(() => parseMemoryToolArgs("code60_forget_memory", bad)).toThrow(
        "Invalid memory request",
      );
    expect(() => parseMemoryToolArgs("code60_search_memories", { query: "" })).toThrow(
      "Invalid memory request",
    );
    expect(() =>
      parseMemoryToolArgs("code60_search_memories", {
        query: "q".repeat(MEMORY_TOOL_LIMITS.queryChars + 1),
      }),
    ).toThrow("Invalid memory request");
  });

  it("reports a record without its transcript evidence", () => {
    const record: MemoryRecord = {
      id,
      version: 1,
      revision: 3,
      conversationId: other,
      projectId: null,
      scope: "conversation",
      evidence: "agent-reported",
      state: "active",
      pinned: true,
      type: "semantic",
      text: "Deploys run from main.",
      subject: "deploys",
      condition: "",
      correction: false,
      citations: [{ sourceId: other, start: 0, end: 5, quote: "Deplo" }],
      createdAt: "2026-11-13T12:00:00.000Z",
      updatedAt: "2026-11-13T12:30:00.000Z",
      eventAt: "2026-11-13T12:00:00.000Z",
      provider: "fixture",
      promptVersion: 1,
      supersedes: null,
      lastUsedAt: null,
    };
    const reported = memoryToolRecord(record);
    expect(reported).toEqual({
      id,
      type: "semantic",
      text: "Deploys run from main.",
      subject: "deploys",
      condition: "",
      scope: "conversation",
      evidence: "agent-reported",
      state: "active",
      pinned: true,
      eventAt: "2026-11-13T12:00:00.000Z",
      updatedAt: "2026-11-13T12:30:00.000Z",
    });
    for (const field of ["citations", "conversationId", "projectId", "provider", "revision"])
      expect(reported).not.toHaveProperty(field);
  });
});
