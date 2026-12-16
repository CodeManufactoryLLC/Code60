import { describe, expect, it } from "vitest";
import { parseOrchestrationChatAction } from "../src/bridge/index.js";
import { savedChatSchema } from "../src/bridge/task-context.js";
import {
  findPromptCatalogEntry,
  renderAssistantRules,
  renderSpecAssistant,
  renderWorkflowAssistant,
  WORKFLOW_ASSISTANT_TEMPLATE,
  WORKFLOW_TOOLS,
} from "../src/contracts/index.js";

const workflowId = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10";
const projectId = "01900000-0000-4000-8000-000000000020";

describe("the workflow assistant's rules", () => {
  it("names the chat's workflow and only tools that exist", () => {
    const rules = renderWorkflowAssistant(workflowId);
    expect(rules).toContain(`the assistant of one workflow, ${workflowId}.`);
    expect(rules).not.toContain("{{");
    const named = rules.match(/code60_\w+/g) ?? [];
    expect(named.length).toBeGreaterThan(3);
    for (const name of named) expect(WORKFLOW_TOOLS).toContain(name);
  });

  it("follows a chat's spec rules, and is absent from a plain chat", () => {
    const workflow = `\n\n${renderWorkflowAssistant(workflowId)}`;
    expect(renderAssistantRules({})).toBe("");
    expect(renderAssistantRules({ workflow: { id: workflowId } })).toBe(workflow);
    expect(renderAssistantRules({ spec: {} })).toBe(`\n\n${renderSpecAssistant(undefined)}`);
    expect(renderAssistantRules({ spec: { id: projectId }, workflow: { id: workflowId } })).toBe(
      `\n\n${renderSpecAssistant(projectId)}${workflow}`,
    );
  });

  it("is catalogued as written", () => {
    const entry = findPromptCatalogEntry("contract.workflow-assistant");
    expect(entry && "builtInText" in entry ? entry.builtInText : undefined).toBe(
      WORKFLOW_ASSISTANT_TEMPLATE,
    );
  });
});

describe("a workflow's assistant chat", () => {
  it("starts in the workflow's project, bound to the workflow", () => {
    const action = { type: "new", projectId, workflow: { id: workflowId } };
    expect(parseOrchestrationChatAction(action)).toEqual(action);
    expect(() =>
      parseOrchestrationChatAction({ type: "new", projectId, workflow: { id: "not-an-id" } }),
    ).toThrow();
    expect(() => parseOrchestrationChatAction({ type: "new", projectId, workflow: {} })).toThrow();
  });

  it("is saved with its workflow", () => {
    const field = savedChatSchema.shape.workflow;
    expect(field.parse({ id: workflowId })).toEqual({ id: workflowId });
    expect(field.parse(undefined)).toBeUndefined();
    expect(() => field.parse({ id: workflowId, extra: true })).toThrow();
  });
});
