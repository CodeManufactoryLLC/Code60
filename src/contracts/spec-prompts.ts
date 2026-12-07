/**
 * Built-in text for the spec assistant (KB-GOV-005): the rules a spec chat gets after the
 * Operating Contract on every turn, and the requests the Specs page's step controls send to it.
 * Each is a `PROMPT_CATALOG` entry with eval coverage in `prompt-evals.ts`.
 *
 * This file must not construct Zod schemas; `index.ts` enables jitless mode before it builds them.
 */

/** Rules for a spec chat (contract.spec-assistant); `{{spec}}` is one of the two lines below. */
export const SPEC_ASSISTANT_TEMPLATE = [
  "--- Spec assistant ---",
  "This chat is a spec assistant. You help the person write one spec in four steps: Intent, Requirements, Design and Plan.",
  "Save every step with the Code60 spec tools. Create the spec and its Intent with code60_create_spec. Write each later step with code60_update_spec.",
  "Write one step per turn. After you save a step, ask the person to review it on the Specs page and end your turn.",
  "Only the person approves a step, with Approve on the Specs page. Approval in chat does not count. Before you write the next step, read the spec with code60_read_spec. If the step before it is still a draft, ask the person to approve it on the Specs page and do not write.",
  "Ground the spec in this project. Read the code you need with read-only tools. Do not change files, run commands that change anything, or start workers.",
  "{{spec}}",
].join("\n");

/** The `{{spec}}` line for a chat that works on one spec. */
export const SPEC_ASSISTANT_BOUND =
  "This chat works on spec {{specId}}. Read it with code60_read_spec before you change it. Do not create another spec. If the person wants a new one, ask them to select New spec on the Specs page.";

/** The `{{spec}}` line for a chat that has not created its spec yet. */
export const SPEC_ASSISTANT_UNBOUND =
  "This chat has no spec yet. When the person says what they want to build, create the spec with code60_create_spec and write only its Intent.";

/** The spec assistant's rules, for the chat's spec or for a chat that has none yet. */
export function renderSpecAssistant(specId: string | undefined): string {
  const spec = specId
    ? SPEC_ASSISTANT_BOUND.replace("{{specId}}", () => specId)
    : SPEC_ASSISTANT_UNBOUND;
  return SPEC_ASSISTANT_TEMPLATE.replace("{{spec}}", () => spec);
}

/** New spec on the Specs page (spec.new). */
export const SPEC_NEW_TEMPLATE =
  "Start a new spec for this idea. Write only its Intent, then stop so I can review it on the Specs page.\n\nIdea:\n{{idea}}";

/** Write step on the Specs page, for the next step after an approved one (spec.write-step). */
export const SPEC_WRITE_STEP_TEMPLATE =
  'Write the {{step}} for spec {{specId}} ("{{title}}"). Read the spec first, write only this step, then stop so I can review it on the Specs page.';

/** Ask for changes on the Specs page, for a step the chat already wrote (spec.revise-step). */
export const SPEC_REVISE_STEP_TEMPLATE =
  'Change the {{step}} of spec {{specId}} ("{{title}}"). Read the spec first, then save the {{step}} again with these changes and stop so I can review it on the Specs page:\n\n{{changes}}';

/** Replaces each `{{field}}` once, in one pass, so inserted text is never read as a field. */
function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{([a-zA-Z]+)\}\}/g, (_match, name: string) => {
    if (!Object.hasOwn(values, name)) throw new Error(`Unknown spec prompt field '${name}'`);
    return values[name] as string;
  });
}

export const renderSpecNew = (idea: string): string =>
  fill(SPEC_NEW_TEMPLATE, { idea: idea.trim() });

export interface SpecStepRequest {
  specId: string;
  title: string;
  /** The step's label in lower case, such as "requirements". */
  step: string;
}

export const renderSpecWriteStep = ({ specId, title, step }: SpecStepRequest): string =>
  fill(SPEC_WRITE_STEP_TEMPLATE, { specId, title, step });

export const renderSpecReviseStep = (
  { specId, title, step }: SpecStepRequest,
  changes: string,
): string => fill(SPEC_REVISE_STEP_TEMPLATE, { specId, title, step, changes: changes.trim() });
