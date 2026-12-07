import { describe, expect, it } from "vitest";
import {
  findPromptCatalogEntry,
  PROMPT_EVAL_COVERAGE,
  renderSpecAssistant,
  renderSpecNew,
  renderSpecResync,
  renderSpecReviseStep,
  renderSpecWriteStep,
  SPEC_ASSISTANT_BOUND,
  SPEC_ASSISTANT_TEMPLATE,
  SPEC_ASSISTANT_UNBOUND,
} from "../src/contracts/index.js";

const specId = "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10";
const builtIn = (id: string) => {
  const entry = findPromptCatalogEntry(id);
  if (!entry || entry.editable) throw new Error(`${id} is not a read-only catalog entry`);
  return entry.builtInText;
};

describe("spec assistant prompts", () => {
  it("renders the rules with the chat's spec, or for a chat without one yet", () => {
    const bound = renderSpecAssistant(specId);
    expect(bound).toBe(
      SPEC_ASSISTANT_TEMPLATE.replace(
        "{{spec}}",
        SPEC_ASSISTANT_BOUND.replace("{{specId}}", specId),
      ),
    );
    expect(bound).toContain(`This chat works on spec ${specId}.`);
    expect(renderSpecAssistant(undefined)).toBe(
      SPEC_ASSISTANT_TEMPLATE.replace("{{spec}}", SPEC_ASSISTANT_UNBOUND),
    );
    // The catalog shows the template and both forms of its last line.
    const shown = builtIn("contract.spec-assistant");
    expect(shown).toContain(SPEC_ASSISTANT_TEMPLATE);
    expect(shown).toContain(SPEC_ASSISTANT_BOUND);
    expect(shown).toContain(SPEC_ASSISTANT_UNBOUND);
  });

  it("renders each step control's request exactly as the catalog shows it", () => {
    const ask = { specId, title: "Inbox alerts", step: "requirements" };
    const fill = (id: string, values: Record<string, string>) =>
      builtIn(id).replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values[name] ?? "");
    expect(renderSpecNew("  Show waiting runs in one inbox.  ")).toBe(
      fill("spec.new", { idea: "Show waiting runs in one inbox." }),
    );
    expect(renderSpecWriteStep(ask)).toBe(fill("spec.write-step", ask));
    expect(renderSpecReviseStep(ask, " Add a requirement for muting. ")).toBe(
      fill("spec.revise-step", { ...ask, changes: "Add a requirement for muting." }),
    );
    const { step: _step, ...spec } = ask;
    expect(renderSpecResync(spec, ["requirements", "design", "plan"])).toBe(
      fill("spec.resync", { ...spec, steps: "requirements, design and plan" }),
    );
    expect(renderSpecResync(spec, ["design", "plan"])).toContain(
      "these steps are out of date: design and plan.",
    );
    expect(renderSpecResync(spec, ["plan"])).toContain("out of date: plan.");
  });

  it("never reads inserted text as a field", () => {
    expect(renderSpecNew("Use {{title}} and $& as written")).toContain(
      "Use {{title}} and $& as written",
    );
  });

  it("covers every spec prompt with the spec assistant eval", () => {
    for (const id of [
      "contract.spec-assistant",
      "spec.new",
      "spec.write-step",
      "spec.revise-step",
      "spec.resync",
    ])
      expect(PROMPT_EVAL_COVERAGE[id as keyof typeof PROMPT_EVAL_COVERAGE]).toMatchObject({
        kind: "eval",
        evals: ["spec-assistant"],
      });
  });
});
