import { describe, expect, it } from "vitest";
import { MCP_TOOL_DEFINITIONS } from "../src/contracts/mcp-tools.js";
import { findPromptCatalogEntry } from "../src/contracts/prompt-catalog.js";
import { PROMPT_EVAL_COVERAGE } from "../src/contracts/prompt-evals.js";
import {
  renderMemoryToolText,
  renderScheduleToolText,
  renderSpecToolText,
  renderToolText,
  renderWorkflowToolText,
  TOOL_KIND_PROMPTS,
  UNCATALOGUED_TOOL_KINDS,
} from "../src/contracts/tool-text.js";

const kindsInUse = [...new Set(MCP_TOOL_DEFINITIONS.map((tool) => tool.kind))];
const catalogued = new Map<string, string>(Object.entries(TOOL_KIND_PROMPTS));
const uncatalogued = new Set<string>(UNCATALOGUED_TOOL_KINDS);

describe("tool descriptions in the prompt catalog (EVAL-1.1.1)", () => {
  it("puts every kind of MCP tool in the catalog or on the shrinking list, never both", () => {
    for (const kind of kindsInUse)
      expect(
        catalogued.has(kind) !== uncatalogued.has(kind),
        `${kind} tools must be catalogued in TOOL_KIND_PROMPTS, or listed in UNCATALOGUED_TOOL_KINDS`,
      ).toBe(true);
  });

  it("lists only kinds that exist, so the uncatalogued list only shrinks", () => {
    for (const kind of uncatalogued) expect(kindsInUse).toContain(kind);
    for (const kind of catalogued.keys()) expect(kindsInUse).toContain(kind);
  });

  it.each([...catalogued])("shows every %s tool as its catalog entry %s", (kind, id) => {
    const entry = findPromptCatalogEntry(id as never);
    if (entry?.editable !== false) throw new Error(`${id} must be a read-only catalog entry`);
    const tools = MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === kind);
    expect(tools.length).toBeGreaterThan(0);
    expect(entry.builtInText).toBe(renderToolText(tools));
    for (const tool of tools)
      expect(entry.builtInText).toContain(`${tool.name}: ${tool.description}`);
  });

  it("builds each family's text from its own definitions", () => {
    const text = (kind: string) =>
      renderToolText(MCP_TOOL_DEFINITIONS.filter((tool) => tool.kind === kind));
    expect(renderMemoryToolText()).toBe(text("memory"));
    expect(renderSpecToolText()).toBe(text("spec"));
    expect(renderScheduleToolText()).toBe(text("schedule"));
    expect(renderWorkflowToolText()).toBe(text("workflow"));
  });

  it("gives every catalogued tool entry coverage, and none is a render test", () => {
    for (const id of catalogued.values())
      expect(PROMPT_EVAL_COVERAGE[id as keyof typeof PROMPT_EVAL_COVERAGE].kind).not.toBe("render");
  });
});
