import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  DEFAULT_OPERATING_CONTRACT_CLAUSES,
  OPERATING_CONTRACT_CLAUSE_IDS,
  OPERATING_CONTRACT_CLAUSES,
  operatingContractClausePromptId,
  PROMPT_DOMAINS,
  type PromptTemplateState,
} from "../bridge/index.js";
import { PromptEditorPage } from "./prompt-editor.js";

const prompt: PromptTemplateState = {
  id: "contract.operating",
  fields: [],
  template: DEFAULT_OPERATING_CONTRACT_CLAUSES,
  source: "built-in",
  fallback: DEFAULT_OPERATING_CONTRACT_CLAUSES,
  fallbackSource: "built-in",
};

it("renders Carbon controls, alphabetical domain sections, canonical IDs, and 13 clause sub-IDs", () => {
  const html = renderToStaticMarkup(
    <PromptEditorPage
      prompts={[prompt]}
      busy={false}
      onSave={async () => true}
      onReset={async () => true}
    />,
  );

  expect(html).toContain("cds--search");
  expect(html).toContain("cds--content-switcher");
  expect(html).toContain("cds--snippet--inline");
  expect(html).toContain("entity-metadata-card");
  expect(html).toContain('aria-label="Prompt details"');
  expect(html).not.toContain("cds--tag");
  expect(html).toContain("cds--form");
  expect(html).toContain("Edit template");
  expect(html).toContain("Preview");
  expect(html).toContain("<textarea");
  expect(html.match(/<textarea/g)).toHaveLength(13);
  expect(html).toContain("contract.operating");
  expect(html).toContain("All (64)");
  expect(html).toContain("Editable (9)");
  expect(html).toContain("Read-only (55)");
  let previousDomainIndex = -1;
  for (const domain of PROMPT_DOMAINS) {
    const marker = `<span>${domain.label}</span>`;
    const index = html.indexOf(marker);
    expect(index).toBeGreaterThan(previousDomainIndex);
    previousDomainIndex = index;
  }
  const customAssistantIndex = html.indexOf("Custom Assistant wrapper");
  const operatingContractIndex = html.indexOf(">Operating Contract<");
  const relayAddendumIndex = html.indexOf("Relay operating addendum");
  expect(customAssistantIndex).toBeGreaterThan(-1);
  expect(operatingContractIndex).toBeGreaterThan(customAssistantIndex);
  expect(relayAddendumIndex).toBeGreaterThan(operatingContractIndex);

  const discardIndex = html.indexOf("Discard changes");
  const resetIndex = html.indexOf("Reset to default");
  const saveIndex = html.indexOf(">Save</button>");
  expect(discardIndex).toBeGreaterThan(-1);
  expect(resetIndex).toBeGreaterThan(discardIndex);
  expect(saveIndex).toBeGreaterThan(resetIndex);

  for (const clause of OPERATING_CONTRACT_CLAUSE_IDS) {
    expect(html).toContain(`>${OPERATING_CONTRACT_CLAUSES[clause]}</label>`);
    expect(html).toContain(`>${operatingContractClausePromptId(clause)}</code>`);
  }
  expect(html).toContain("contract.relay-addendum");
  expect(html).not.toContain("plan.accepted.project");
  expect(html).not.toContain("Assembled Operating Contract");
  expect(html).not.toContain("Preview with sample values");
  expect(html).not.toContain("MCP tool descriptions");
  expect(html).not.toContain("Input contract");
});

it("shows a clause's template error under that clause only, not again below the clauses", () => {
  const first = OPERATING_CONTRACT_CLAUSE_IDS[0] as (typeof OPERATING_CONTRACT_CLAUSE_IDS)[number];
  const broken = {
    ...prompt,
    template: { ...DEFAULT_OPERATING_CONTRACT_CLAUSES, [first]: "Use {{unknown" },
  } as PromptTemplateState;
  const html = renderToStaticMarkup(
    <PromptEditorPage
      prompts={[broken]}
      busy={false}
      onSave={async () => true}
      onReset={async () => true}
    />,
  );
  expect(html).toContain("cds--form-requirement");
  expect(html).not.toContain("Could not render the template.");
});
