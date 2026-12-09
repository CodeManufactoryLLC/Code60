import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WorkflowDraft, WorkflowRecord, WorkflowTemplate } from "../bridge/index.js";
import { WorkflowTemplateEditor } from "./workflow-template-editor.js";
import {
  fillScheduledAction,
  fillWorkflowTemplate,
  keepWorkflowTemplateRepeats,
  type WorkflowTemplateEditorHost,
  workflowTemplateBlocker,
  workflowTemplateDraft,
  workflowTemplateEditorActions,
  workflowTemplateFromRecord,
  workflowTemplateStanding,
} from "./workflow-template-form.js";

const once = (name: string) => ({ name, instructions: "Do it.", verify: "Done.", checks: [] });

/** One task that runs once, then one copy of "Migrate" for each service, all together. */
const template: WorkflowTemplate = {
  id: "11111111-1111-4111-8111-111111111111",
  revision: 2,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  name: "Migrate",
  description: "",
  parameters: [{ key: "services", label: "Services", type: "list", required: true }],
  tasks: [
    once("Plan"),
    {
      name: "Migrate {{services}}",
      instructions: "Move {{services}}.",
      verify: "{{services}} builds.",
      checks: [],
      repeat: "services",
      repeatTogether: true,
    },
  ],
};
const draft: WorkflowDraft = {
  name: "",
  repositoryToken: "22222222-2222-4222-8222-222222222222",
  provider: "claude",
  tasks: [{ name: "", instructions: "", verify: "", checks: [] }],
  repairs: 2,
  retries: 2,
  autoApprove: true,
};
const values = { services: "api\nweb" };
const places = (tasks: WorkflowDraft["tasks"]) =>
  tasks.map((task) => `${task.id} ${task.stage} ${task.lane}`);

function editor(initial: WorkflowTemplateEditorHost["draft"]) {
  const state = { draft: initial };
  const host: WorkflowTemplateEditorHost = {
    api: { workflow: async () => null },
    saved: template,
    get draft() {
      return state.draft;
    },
    literal: "",
    parameterName: "",
    busy: false,
    alive: { current: true },
    selection: () => "",
    setDraft: (next) => {
      state.draft = next;
    },
    setLiteral: () => {},
    setParameterName: () => {},
    setNotice: () => {},
    setBusy: () => {},
    setError: () => {},
    onSaved: () => {},
  };
  return { state, actions: () => workflowTemplateEditorActions(host) };
}
const value = (text: string) => ({ target: { value: text } });

describe("the template editor with stages", () => {
  const markup = (saved: WorkflowTemplate) =>
    renderToStaticMarkup(
      <WorkflowTemplateEditor
        api={{ workflow: async () => null }}
        saved={saved}
        initial={workflowTemplateDraft(saved)}
        onSaved={() => {}}
        onClose={() => {}}
      />,
    );

  it("offers stages, and how the copies of a repeating task run", () => {
    const html = markup(template);
    expect(html).toContain("Run tasks in stages");
    expect(html).toContain("Copies of task 2 run");
    expect(html).toContain("One after another");
    expect(html).toContain("At the same time");
    expect(html).toContain('aria-label="About copies of task 2"');
    expect(html).toContain("A stage holds 12 tasks; more copies fill the stages after it.");
    // A task that runs once has no copies to order.
    expect(html).not.toContain("Copies of task 1 run");
  });

  it("shows where each task of a template with stages sits", () => {
    const staged: WorkflowTemplate = {
      ...template,
      tasks: template.tasks.map((task, index) => ({
        ...task,
        id: `T${index + 1}`,
        stage: index + 1,
        lane: "Lane A",
        needs: [],
      })),
    };
    const html = markup(staged);
    expect(html).toContain("Stage 1");
    expect(html).toContain("Stage 2");
    expect(html).toContain("Lane A");
  });

  it("sets and clears the choice, and drops it with the repeat", () => {
    const { state, actions } = editor(workflowTemplateDraft(template));
    const second = () => state.draft.tasks[1];

    actions().setRepeatTogether(1)(value(""));
    expect(second()).not.toHaveProperty("repeatTogether");
    actions().setRepeatTogether(1)(value("together"));
    expect(second()?.repeatTogether).toBe(true);
    // A task that runs once has no copies, so the choice does nothing.
    actions().setRepeatTogether(0)(value("together"));
    expect(state.draft.tasks[0]).not.toHaveProperty("repeatTogether");

    // Choosing the list again keeps the choice; running once drops it.
    actions().setRepeat(1)(value("services"));
    expect(second()?.repeatTogether).toBe(true);
    actions().setRepeat(1)(value(""));
    expect(second()).not.toHaveProperty("repeat");
    expect(second()).not.toHaveProperty("repeatTogether");
  });

  it("drops the choice when the list parameter goes, and follows a rename", () => {
    const { state, actions } = editor(workflowTemplateDraft(template));
    actions().parameter(0).setKey(value("apps"));
    expect(state.draft.tasks[1]).toMatchObject({ repeat: "apps", repeatTogether: true });
    actions().parameter(0).remove();
    expect(state.draft.tasks[1]).not.toHaveProperty("repeat");
    expect(state.draft.tasks[1]).not.toHaveProperty("repeatTogether");
    expect(keepWorkflowTemplateRepeats(template.tasks, template.parameters)[1]).toEqual(
      template.tasks[1],
    );
  });

  it("does not save a template whose stages have a problem", () => {
    const ready = workflowTemplateDraft(template);
    expect(workflowTemplateBlocker(ready)).toBeNull();
    const sameLane = {
      ...ready,
      tasks: ready.tasks.map((task, index) => ({
        ...task,
        id: `T${index + 1}`,
        stage: 1,
        lane: "Lane A",
        needs: [],
      })),
    };
    expect(workflowTemplateBlocker(sameLane)).toBe(
      "Fix the stage problems shown on the tasks to save.",
    );
  });

  it("starts a template from a past workflow with stages and keeps them", () => {
    const definition = {
      name: "Two at once",
      provider: "claude",
      tasks: [
        { ...once("API"), id: "T1", stage: 1, lane: "Lane A", needs: [] },
        { ...once("Web"), id: "T2", stage: 1, lane: "Lane B", needs: [] },
      ],
      repairs: 1,
      retries: 1,
      autoApprove: false,
    } satisfies WorkflowRecord["definition"];
    const seed = workflowTemplateFromRecord(definition);
    expect(places(seed.tasks)).toEqual(["T1 1 Lane A", "T2 1 Lane B"]);
    expect(workflowTemplateBlocker(seed)).toBeNull();
  });
});

describe("filling a template with copies that run at the same time", () => {
  const input = { template, values, draft, rendered: null, replace: false, keepTitle: false };

  it("gives the wizard tasks with their stages and lanes", () => {
    const result = fillWorkflowTemplate(input);
    if (result.kind !== "apply") throw new Error("expected the template to apply");
    expect(places(result.draft.tasks)).toEqual(["T1 1 Lane A", "T2-1 2 Lane A", "T2-2 2 Lane B"]);
    expect(result.draft.tasks.map((task) => task.name)).toEqual([
      "Plan",
      "Migrate api",
      "Migrate web",
    ]);
  });

  it("asks before replacing tasks that were moved after the last fill", () => {
    const first = fillWorkflowTemplate(input);
    if (first.kind !== "apply") throw new Error("expected the template to apply");
    const again = { ...input, draft: first.draft, rendered: first.rendered };
    expect(fillWorkflowTemplate(again).kind).toBe("apply");
    const moved = {
      ...first.draft,
      tasks: first.draft.tasks.map((task, index) =>
        index === 2 ? { ...task, lane: "Lane D" } : task,
      ),
    };
    expect(fillWorkflowTemplate({ ...again, draft: moved })).toEqual({ kind: "confirm" });
    expect(
      workflowTemplateStanding(
        { ...(first.draft.template as NonNullable<WorkflowDraft["template"]>) },
        [template],
        moved.tasks,
      ),
    ).toBe("The tasks were edited after the template was filled in.");
    expect(
      workflowTemplateStanding(
        first.draft.template as NonNullable<WorkflowDraft["template"]>,
        [template],
        first.draft.tasks,
      ),
    ).toBeNull();
  });

  it("says why a list is too long instead of filling", () => {
    const wide: WorkflowTemplate = {
      ...template,
      tasks: [
        ...Array.from({ length: 11 }, (_, index) => once(`Step ${index + 1}`)),
        ...template.tasks.slice(1),
      ],
    };
    const many = Array.from({ length: 13 }, (_, index) => `s${index}`).join("\n");
    expect(fillWorkflowTemplate({ ...input, template: wide, values: { services: many } })).toEqual({
      kind: "issues",
      message:
        "The template produces 13 stages; the limit is 12. Shorten a list or use fewer tasks.",
    });
  });

  it("keeps the stages in a scheduled job", () => {
    const action = {
      type: "workflow" as const,
      provider: "claude",
      baseBranch: "main",
      tasks: draft.tasks,
      repairs: 2,
      retries: 2,
      autoApprove: true,
    };
    const filled = fillScheduledAction(action, template, values);
    if (!("action" in filled)) throw new Error(filled.error);
    expect(places(filled.action.tasks)).toEqual(["T1 1 Lane A", "T2-1 2 Lane A", "T2-2 2 Lane B"]);
  });
});
