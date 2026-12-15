import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  ApplicationClient,
  WorkflowTemplateParameter as Parameter,
  WorkflowDraft,
  WorkflowDraftRecord,
  WorkflowRecord,
  WorkflowTemplate,
} from "../bridge/index.js";
import { AutomationTemplateFill } from "./automation-template.js";
import { WorkflowForm } from "./workflow-form.js";
import { WorkflowTemplateEditor } from "./workflow-template-editor.js";
import {
  addWorkflowTemplateParameter,
  applyWorkflowTemplateFill,
  chooseScheduledTemplate,
  editScheduledTasks,
  emptyWorkflowTemplate,
  fillScheduledAction,
  fillScheduledTemplate,
  fillWorkflowTemplate,
  keepWorkflowTemplateRepeats,
  makeWorkflowTemplateParameter,
  offerTemplateRepository,
  readWorkflowTemplates,
  updateWorkflowTemplateParameter,
  type WorkflowsPageHost,
  type WorkflowTemplateEditorHost,
  workflowDraftSeed,
  workflowOriginLabel,
  workflowsPageActions,
  workflowTemplateBlocker,
  workflowTemplateDraft,
  workflowTemplateEditorActions,
  workflowTemplateFromRecord,
  workflowTemplateLists,
  workflowTemplateOptions,
  workflowTemplateSettings,
  workflowTemplateStanding,
  workflowTemplateValueRows,
  workflowTemplateValuesBlocker,
} from "./workflow-template-form.js";
import {
  type WorkflowWizardHost,
  workflowTemplateWizardSteps,
  workflowWizardActions,
  workflowWizardBlocker,
} from "./workflow-wizard.js";
import {
  WorkflowParametersPage,
  WorkflowSetupPage,
  WorkflowStartSummary,
  WorkflowWizardNav,
  WorkflowWizardProgress,
} from "./workflow-wizard-pages.js";
import { WorkflowDraftRow, WorkflowHistoryRow, WorkflowTemplateRow } from "./workflows.js";

const template: WorkflowTemplate = {
  id: "11111111-1111-4111-8111-111111111111",
  revision: 3,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  name: "Fix {{ticket}}",
  description: "Repairs one ticket.",
  parameters: [
    { key: "ticket", label: "Ticket", type: "text", required: true, help: "Tracker ID" },
    { key: "area", label: "Area", type: "choice", required: false, options: ["api", "ui"] },
    { key: "notes", label: "Notes", type: "multiline", required: false, default: "none" },
  ],
  tasks: [
    {
      name: "Repair {{ticket}}",
      instructions: "Fix {{ticket}}. {{notes}}",
      verify: "Check {{ticket}}",
      checks: ["npm test"],
    },
  ],
  settings: { repairs: 1, retries: 0, autoApprove: false },
  lastRepositoryLabel: "/work/repo",
};
const { lastRepositoryLabel: _label, ...neverRun } = template;
const draft: WorkflowDraft = {
  name: "",
  repositoryToken: "22222222-2222-4222-8222-222222222222",
  provider: "claude",
  tasks: [{ name: "", instructions: "", verify: "", checks: [] }],
  repairs: 2,
  retries: 2,
  autoApprove: true,
};
const filledTask = {
  name: "Repair A-1",
  instructions: "Fix A-1. none",
  verify: "Check A-1",
  checks: ["npm test"],
};
const filledTasks = [filledTask];

describe("filling a template in the wizard", () => {
  const input = { template, values: { ticket: "A-1" }, draft, rendered: null, replace: false };

  it("fills the draft and records where the tasks came from", () => {
    const result = fillWorkflowTemplate({ ...input, keepTitle: false });
    if (result.kind !== "apply") throw new Error("expected the template to apply");
    expect(result.draft).toMatchObject({
      name: "Fix A-1",
      tasks: filledTasks,
      template: {
        templateId: template.id,
        templateName: "Fix {{ticket}}",
        templateRevision: 3,
        values: { ticket: "A-1" },
        modified: false,
      },
    });
    const titled = fillWorkflowTemplate({
      ...input,
      draft: { ...draft, name: "Mine" },
      keepTitle: true,
    });
    expect(titled.kind === "apply" && titled.draft.name).toBe("Mine");
  });

  it("asks before replacing tasks edited after the last fill", () => {
    const first = fillWorkflowTemplate({ ...input, keepTitle: false });
    if (first.kind !== "apply") throw new Error("expected the template to apply");
    const edited = {
      ...first.draft,
      tasks: [{ ...filledTask, verify: "Check harder" }],
    };
    const again = { ...input, draft: edited, rendered: first.rendered, keepTitle: false };
    expect(fillWorkflowTemplate(again)).toEqual({ kind: "confirm" });
    expect(fillWorkflowTemplate({ ...again, replace: true }).kind).toBe("apply");
    expect(fillWorkflowTemplate({ ...again, draft: first.draft }).kind).toBe("apply");
  });

  it("reports missing values instead of filling", () => {
    expect(fillWorkflowTemplate({ ...input, values: {}, keepTitle: false })).toEqual({
      kind: "issues",
      message: "Ticket is required.",
    });
    expect(workflowTemplateValuesBlocker(template, {})).toBe("Ticket is required.");
    expect(workflowTemplateValuesBlocker(template, { ticket: "A-1" })).toBeNull();
  });

  it("swaps Describe for Parameters and blocks on the template's values", () => {
    expect(workflowTemplateWizardSteps.map((step) => step.label)).toEqual([
      "Setup",
      "Parameters",
      "Tasks",
      "Start",
    ]);
    const state = { repositorySelected: true, providerSelected: true, tasks: draft.tasks };
    expect(workflowWizardBlocker(1, { ...state, templateBlocker: "Ticket is required." })).toBe(
      "Ticket is required.",
    );
    expect(workflowWizardBlocker(1, { ...state, templateBlocker: null })).toBeNull();
  });

  it("routes Next on Parameters through the template fill", () => {
    const calls: string[] = [];
    const host = {
      api: { workflow: async () => null },
      formId: "f",
      draft,
      step: 1,
      review: null,
      revision: { current: 0 },
      alive: { current: true },
      generation: { current: null },
      titleOwned: { current: false },
      change: () => {},
      cancelDraft: () => {},
      perform: () => {},
      setStep: (step: number) => calls.push(`step:${step}`),
      setError: () => {},
      setReview: () => {},
      setRepository: () => {},
      setAdvanced: () => {},
      onCreated: () => {},
      fillTemplate: (replace: boolean) => calls.push(`fill:${replace}`),
    } as unknown as WorkflowWizardHost;
    const actions = workflowWizardActions(host);
    actions.next();
    actions.replaceTemplateEdits();
    actions.keepTemplateEdits();
    expect(calls).toEqual(["fill:false", "fill:true", "step:2"]);
  });
});

describe("writing a template", () => {
  const record = {
    name: "Fix PROJ-9",
    provider: "claude",
    tasks: [{ name: "Repair PROJ-9", instructions: "See PROJ-9", verify: "Check", checks: [] }],
    repairs: 3,
    retries: 1,
    autoApprove: false,
    turnTimeoutMinutes: 30,
  } satisfies WorkflowRecord["definition"];

  it("starts from a past workflow and makes a parameter from its text", () => {
    const seed = workflowTemplateFromRecord(record);
    expect(seed.settings).toEqual({
      repairs: 3,
      retries: 1,
      autoApprove: false,
      turnTimeoutMinutes: 30,
    });
    const made = makeWorkflowTemplateParameter(seed, "PROJ-9", "");
    if (!made.ok) throw new Error(made.message);
    expect(made.message).toBe("Replaced the text in 3 places with {{proj_9}}.");
    expect(made.draft.tasks[0]?.name).toBe("Repair {{proj_9}}");
    expect(makeWorkflowTemplateParameter(seed, " ", "")).toMatchObject({ ok: false });
    expect(makeWorkflowTemplateParameter(seed, "absent", "x").message).toBe(
      "That text does not appear in the template name or its tasks.",
    );
    expect(makeWorkflowTemplateParameter(seed, "PROJ-9", "Bad Name").message).toContain(
      "lowercase letters",
    );
    expect(makeWorkflowTemplateParameter(made.draft, "Repair", "proj_9").message).toBe(
      'A parameter named "proj_9" exists.',
    );
    const full = {
      ...seed,
      parameters: Array.from({ length: 20 }, (_, index) => ({
        key: `p${index}`,
        label: "P",
        type: "text" as const,
        required: false,
      })),
    };
    expect(makeWorkflowTemplateParameter(full, "PROJ-9", "x").message).toContain("at most 20");
    expect(addWorkflowTemplateParameter(full.parameters)).toBeNull();
  });

  it("says what a template still needs before it can be saved", () => {
    const blank = emptyWorkflowTemplate();
    expect(workflowTemplateBlocker(blank)).toBe("Give the template a name.");
    expect(workflowTemplateBlocker({ ...blank, name: "T", tasks: [] })).toBe(
      "Add at least one task.",
    );
    expect(workflowTemplateBlocker({ ...blank, name: "T" })).toBe(
      "Task 1: Needs a name, instructions and verification criteria.",
    );
    const ready = workflowTemplateDraft(template);
    expect(workflowTemplateBlocker(ready)).toBeNull();
    const [ticket, area] = ready.parameters as [Parameter, Parameter];
    expect(workflowTemplateBlocker({ ...ready, parameters: [ticket, ticket] })).toBe(
      'Two parameters are named "ticket".',
    );
    expect(workflowTemplateBlocker({ ...ready, parameters: [{ ...ticket, key: "" }] })).toContain(
      '"(unnamed)" must start with a letter',
    );
    expect(workflowTemplateBlocker({ ...ready, parameters: [{ ...ticket, label: " " }] })).toBe(
      'Parameter "ticket" needs a label.',
    );
    expect(workflowTemplateBlocker({ ...ready, parameters: [{ ...area, options: [] }] })).toBe(
      'Parameter "area" needs at least one option.',
    );
    expect(workflowTemplateBlocker({ ...ready, description: "x".repeat(1_001) })).toBe(
      "A field is longer than its limit.",
    );
  });

  it("edits parameters, dropping fields their type no longer uses", () => {
    const added = addWorkflowTemplateParameter(template.parameters);
    expect(added?.at(-1)).toEqual({ key: "value", label: "Value", type: "text", required: true });
    const next = updateWorkflowTemplateParameter(template.parameters, 1, {
      type: "text",
      default: "",
      help: "",
    });
    expect(next[1]).toEqual({ key: "area", label: "Area", type: "text", required: false });
    expect(next[0]).toBe(template.parameters[0]);
    expect(workflowTemplateOptions(" api, ui ,api,, ")).toEqual(["api", "ui"]);
  });

  it("renders the editor with parameters, tasks and warnings", () => {
    const html = renderToStaticMarkup(
      <WorkflowTemplateEditor
        api={{ workflow: async () => null }}
        saved={template}
        initial={{
          ...workflowTemplateDraft(template),
          parameters: [
            ...template.parameters,
            { key: "spare", label: "Spare", type: "text", required: false },
          ],
        }}
        onSaved={() => {}}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Template name");
    expect(html).toContain("Options, separated by commas");
    expect(html).toContain("Make parameter");
    expect(html).toContain("Parameter &quot;spare&quot; is not used by any task.");
    expect(html).toContain("Save template");
    const blank = renderToStaticMarkup(
      <WorkflowTemplateEditor
        api={{ workflow: async () => null }}
        initial={emptyWorkflowTemplate()}
        onSaved={() => {}}
        onClose={() => {}}
      />,
    );
    expect(blank).toContain("Give the template a name.");
  });
});

describe("repeated tasks", () => {
  const listed: WorkflowTemplate = {
    ...template,
    name: "Migrate",
    parameters: [
      { key: "services", label: "Services", type: "list", required: true, help: "Short names." },
    ],
    tasks: [
      {
        name: "Migrate {{services}}",
        instructions: "Move {{services}}.",
        verify: "{{services}} builds.",
        checks: [],
        repeat: "services",
      },
    ],
  };

  it("offers a repeat per task and a list field, one item per line", () => {
    const html = renderToStaticMarkup(
      <WorkflowTemplateEditor
        api={{ workflow: async () => null }}
        saved={listed}
        initial={workflowTemplateDraft(listed)}
        onSaved={() => {}}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Repeated tasks");
    expect(html).toContain("Once for each item in Services");
    expect(html).toContain("Default items, one per line (optional)");
    expect(
      renderToStaticMarkup(
        <WorkflowTemplateEditor
          api={{ workflow: async () => null }}
          saved={template}
          initial={workflowTemplateDraft(template)}
          onSaved={() => {}}
          onClose={() => {}}
        />,
      ),
    ).not.toContain("Repeated tasks");
    const field = renderToStaticMarkup(
      <WorkflowParametersPage
        formId="f"
        template={listed}
        values={{ services: "api" }}
        editsAtRisk={false}
        actions={{ replaceTemplateEdits: () => {}, keepTemplateEdits: () => {} }}
        onChange={() => {}}
      />,
    );
    expect(field).toContain("One item per line. Short names.");
    expect(field).toContain("<textarea");
  });

  it("sets and clears a repeat, and keeps it valid as parameters change", () => {
    const state: { draft: WorkflowTemplateEditorHost["draft"] } = {
      draft: { ...workflowTemplateDraft(listed), tasks: [filledTask] },
    };
    const host: WorkflowTemplateEditorHost = {
      api: { workflow: async () => null },
      saved: listed,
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
    const actions = () => workflowTemplateEditorActions(host);
    const value = (text: string) => ({ target: { value: text } });
    const repeat = () => state.draft.tasks[0]?.repeat;

    actions().setRepeat(0)(value("services"));
    expect(repeat()).toBe("services");
    actions().parameter(0).setKey(value("apps"));
    expect(repeat()).toBe("apps");
    actions().parameter(0).setType(value("text"));
    expect(repeat()).toBeUndefined();

    actions().parameter(0).setType(value("list"));
    actions().setRepeat(0)(value("apps"));
    actions().setRepeat(0)(value(""));
    expect(repeat()).toBeUndefined();
    actions().setRepeat(0)(value("apps"));
    actions().parameter(0).remove();
    expect(repeat()).toBeUndefined();
    expect(workflowTemplateLists(state.draft.parameters)).toEqual([]);
    expect(keepWorkflowTemplateRepeats(listed.tasks, listed.parameters)[0]?.repeat).toBe(
      "services",
    );
  });

  it("fills a different number of tasks from the same template", () => {
    const fill = (services: string) => fillScheduledTemplate(listed, { services });
    const two = fill("api\nweb");
    const three = fill("api\nweb\nworker");
    expect(two.ok && two.tasks.map((task) => task.name)).toEqual(["Migrate api", "Migrate web"]);
    expect(three.ok && three.tasks).toHaveLength(3);
  });
});

describe("template pages", () => {
  const actions = { replaceTemplateEdits: () => {}, keepTemplateEdits: () => {} };

  it("renders one field per parameter and warns before replacing edits", () => {
    const html = renderToStaticMarkup(
      <WorkflowParametersPage
        formId="f"
        template={template}
        values={{ ticket: "A-1" }}
        editsAtRisk
        actions={actions}
        onChange={() => {}}
      />,
    );
    expect(html).toContain("Repairs one ticket.");
    expect(html).toContain("Tracker ID");
    expect(html).toContain("Area (optional)");
    expect(html).toContain("<textarea");
    expect(html).toContain("Replace my edits");
    const none = renderToStaticMarkup(
      <WorkflowParametersPage
        formId="f"
        template={{ ...template, parameters: [], description: "" }}
        values={{}}
        editsAtRisk={false}
        actions={actions}
        onChange={() => {}}
      />,
    );
    expect(none).toContain("This template has no parameters.");
    expect(none).not.toContain("Keep my edits");
  });

  it("shows the template, its values and full task detail before approval", () => {
    const use = {
      templateId: template.id,
      templateName: "Fix {{ticket}}",
      templateRevision: 3,
      values: { ticket: "A-1", notes: "" },
      modified: true,
    };
    expect(workflowTemplateValueRows(use, template)).toEqual([
      { label: "Ticket", value: "A-1" },
      { label: "Notes", value: "none" },
    ]);
    expect(workflowTemplateValueRows(use, undefined)[0]).toEqual({ label: "ticket", value: "A-1" });
    const html = renderToStaticMarkup(
      <WorkflowStartSummary
        formId="f"
        draft={{ ...draft, name: "Fix A-1", tasks: filledTasks, template: use }}
        repositoryLabel="/work/repo"
        providerLabel="Claude"
        template={template}
      />,
    );
    expect(html).toContain("Fix {{ticket}} (tasks edited after filling in)");
    expect(html).toContain("<dt>Ticket</dt><dd>A-1</dd>");
    expect(html).toContain("Fix A-1. none");
    expect(html).toContain("npm test");
    const bare = renderToStaticMarkup(
      <WorkflowStartSummary
        formId="f"
        draft={{ ...draft, tasks: [{ ...filledTask, checks: [] }] }}
        repositoryLabel="/work/repo"
        providerLabel="Claude"
      />,
    );
    expect(bare).not.toContain("<dt>Template</dt>");
    expect(bare).toContain("<p>None</p>");
  });

  it("labels the template path in the progress bar, navigation and Setup", () => {
    expect(renderToStaticMarkup(<WorkflowWizardProgress step={1} template />)).toContain(
      "Parameters",
    );
    const wizard = workflowWizardActions({ step: 1 } as WorkflowWizardHost);
    const nav = (templated: boolean) =>
      renderToStaticMarkup(
        <WorkflowWizardNav
          step={1}
          busy={false}
          blocked={false}
          template={templated}
          actions={wizard}
          onClose={() => {}}
        />,
      );
    expect(nav(false)).toContain("Write tasks myself");
    expect(nav(true)).not.toContain("Write tasks myself");
    const setup = renderToStaticMarkup(
      <WorkflowSetupPage
        formId="f"
        repositoryLabel="/work/repo"
        repositoryBusy
        providers={[{ id: "claude", name: "Claude", ready: true }]}
        selectedProvider="claude"
        title=""
        actions={wizard}
        onProvider={() => {}}
      />,
    );
    expect(setup).toContain("Another workflow is active in this repository.");
  });

  it("opens the wizard for a template with its settings applied", () => {
    const html = renderToStaticMarkup(
      <WorkflowForm
        api={{ workflow: async () => null } as unknown as ApplicationClient}
        template={template}
        providers={[{ id: "claude", name: "Claude", ready: true }]}
        defaultProvider="claude"
        providerReady
        active
        onProvider={() => {}}
        onCreated={() => {}}
        onClose={() => {}}
      />,
    );
    expect(html).toContain("Parameters");
    expect(html).not.toContain("Describe");
    expect(workflowTemplateSettings(template)).toEqual(template.settings);
    expect(workflowTemplateSettings(undefined)).toEqual({});
  });
});

describe("templates outside the wizard", () => {
  const use = {
    templateId: template.id,
    templateName: "Fix {{ticket}}",
    templateRevision: 3,
    values: { ticket: "A-1" },
    modified: false,
  };

  it("names a workflow's origin and template in history", () => {
    const definition = { ...draft, tasks: filledTasks };
    expect(workflowOriginLabel({ definition })).toBe("Manual");
    expect(
      workflowOriginLabel({
        definition: { ...definition, template: use },
        origin: {
          kind: "scheduled",
          automationId: template.id,
          automationName: "Nightly",
          executionId: template.id,
          scheduledFor: null,
        },
      }),
    ).toBe("Scheduled, from template Fix {{ticket}}");
    expect(
      workflowOriginLabel({
        definition,
        origin: { kind: "chat", chatId: "chat-1", projectId: template.id },
      }),
    ).toBe("Chat");
  });

  it("fills a scheduled job and says when it falls behind its template", () => {
    const filled = fillScheduledTemplate(template, { ticket: "A-1" });
    if (!filled.ok) throw new Error(filled.message);
    expect(filled.tasks).toEqual(filledTasks);
    expect(filled.settings).toEqual({ repairs: 1, retries: 0, autoApprove: false });
    expect(
      fillScheduledTemplate({ ...template, settings: undefined }, { ticket: "A" }),
    ).toMatchObject({ ok: true, settings: {} });
    expect(fillScheduledTemplate(template, {})).toEqual({
      ok: false,
      message: "Ticket is required.",
    });
    expect(workflowTemplateStanding(filled.template, null, filled.tasks)).toBeNull();
    expect(workflowTemplateStanding(filled.template, [template], filled.tasks)).toBeNull();
    expect(workflowTemplateStanding(filled.template, [], filled.tasks)).toBe(
      "The template has since been deleted.",
    );
    expect(
      workflowTemplateStanding(filled.template, [{ ...template, revision: 4 }], filled.tasks),
    ).toContain("newer revision");
    expect(
      workflowTemplateStanding({ ...filled.template, modified: true }, [template], filled.tasks),
    ).toBe("The tasks were edited after the template was filled in.");
  });

  it("shows a scheduled job's template before the template list has loaded", () => {
    const action = {
      type: "workflow" as const,
      provider: "claude",
      baseBranch: "main",
      tasks: filledTasks,
      repairs: 2,
      retries: 2,
      autoApprove: true,
    };
    const render = (withTemplate: boolean) =>
      renderToStaticMarkup(
        <AutomationTemplateFill
          api={{ workflow: async () => ({ templates: [] }) }}
          id="job"
          active
          action={withTemplate ? { ...action, template: use } : action}
          disabled={false}
          onAction={() => {}}
        />,
      );
    expect(render(false)).toBe("");
    expect(render(true)).toContain("Tasks filled in from template Fix {{ticket}}.");
  });
});

describe("template editor actions", () => {
  function editor(overrides: Partial<WorkflowTemplateEditorHost> = {}) {
    const calls: string[] = [];
    const host: WorkflowTemplateEditorHost = {
      api: { workflow: async () => ({ ...template, revision: 4 }) },
      saved: template,
      draft: workflowTemplateDraft(template),
      literal: "",
      parameterName: "",
      busy: false,
      alive: { current: true },
      selection: () => "",
      setDraft: (next) => {
        host.draft = next;
        calls.push("draft");
      },
      setLiteral: (text) => calls.push(`literal:${text}`),
      setParameterName: (text) => calls.push(`name:${text}`),
      setNotice: (text) => calls.push(`notice:${text}`),
      setBusy: (busy) => calls.push(`busy:${busy}`),
      setError: (message) => calls.push(`error:${message}`),
      onSaved: (saved) => calls.push(`saved:${saved.revision}`),
      ...overrides,
    };
    return { host, calls, actions: () => workflowTemplateEditorActions(host) };
  }
  const value = (text: string) => ({ target: { value: text } });

  it("edits the name, description, tasks and each parameter field", () => {
    const { host, actions } = editor();
    actions().setName(value("Renamed"));
    actions().setDescription(value("About"));
    actions().setTasks([filledTask]);
    expect(host.draft).toMatchObject({
      name: "Renamed",
      description: "About",
      tasks: [filledTask],
    });
    actions().parameter(0).setKey(value("issue"));
    actions().parameter(0).setLabel(value("Issue"));
    actions().parameter(0).setType(value("choice"));
    actions().parameter(0).setOptions(value("a, b"));
    actions().parameter(0).setDefault(value("a"));
    actions().parameter(0).setHelp(value("Pick one"));
    actions()
      .parameter(0)
      .setRequired({ target: { checked: false } });
    expect(host.draft.parameters[0]).toEqual({
      key: "issue",
      label: "Issue",
      type: "choice",
      required: false,
      options: ["a", "b"],
      default: "a",
      help: "Pick one",
    });
    actions().parameter(0).remove();
    actions().addParameter();
    expect(host.draft.parameters.map((parameter) => parameter.key)).toEqual([
      "area",
      "notes",
      "value",
    ]);
  });

  it("captures selected text and makes it a parameter", () => {
    const picked = editor({ selection: () => "  Repair  " });
    picked.actions().captureSelection();
    picked.actions().setLiteral(value("typed"));
    picked.actions().setParameterName(value("verb"));
    expect(picked.calls).toEqual(["literal:Repair", "literal:typed", "name:verb"]);
    const nothing = editor();
    nothing.actions().captureSelection();
    nothing.actions().makeParameter();
    expect(nothing.calls).toEqual(["notice:Enter or select the text to turn into a parameter."]);
    const made = editor({ literal: "Repair", parameterName: "verb" });
    made.actions().makeParameter();
    expect(made.calls).toEqual([
      "notice:Replaced the text in 1 place with {{verb}}.",
      "draft",
      "literal:",
      "name:",
    ]);
    expect(made.host.draft.tasks[0]?.name).toBe("{{verb}} {{ticket}}");
  });

  it("saves the named revision and reports a failure without closing", async () => {
    const requests: unknown[] = [];
    const ok = editor({
      api: {
        workflow: async (request) => {
          requests.push(request);
          return { ...template, revision: 4 };
        },
      },
    });
    await ok.actions().save();
    expect(requests[0]).toMatchObject({ action: "saveTemplate", id: template.id, revision: 3 });
    expect(ok.calls).toEqual(["busy:true", "error:", "saved:4", "busy:false"]);

    const created = editor({ saved: undefined });
    await created.actions().save();
    expect(created.calls).toContain("saved:4");

    const failed = editor({
      api: {
        workflow: async () => {
          throw new Error("This template changed.");
        },
      },
    });
    await failed.actions().save();
    expect(failed.calls).toEqual([
      "busy:true",
      "error:",
      "error:This template changed.",
      "busy:false",
    ]);

    const gone = editor({
      alive: { current: false },
      api: {
        workflow: async () => {
          throw new Error("late");
        },
      },
    });
    await gone.actions().save();
    expect(gone.calls).toEqual(["busy:true", "error:"]);
    const blocked = editor({ draft: emptyWorkflowTemplate() });
    await blocked.actions().save();
    await editor({ busy: true }).actions().save();
    expect(blocked.calls).toEqual([]);
  });
});

const randomDraft = "55555555-5555-4555-8555-555555555555";

describe("workflows page actions", () => {
  const record = {
    id: "33333333-3333-4333-8333-333333333333",
    name: "Fix A-1",
    createdAt: "2026-12-03T00:00:00.000Z",
    state: "submitted",
    definition: { ...draft, name: "Fix A-1", tasks: filledTasks },
  } as unknown as WorkflowRecord;
  const saved: WorkflowDraftRecord = {
    id: "44444444-4444-4444-8444-444444444444",
    repository: "/work/repo",
    repositoryIdentity: "repo",
    definition: { ...draft, name: "From chat", tasks: filledTasks },
    baseBranch: "main",
    revision: 2,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    createdBy: { kind: "chat", chatId: "chat-1" },
    history: [],
  };
  function page(drafts: WorkflowDraftRecord[] = []) {
    const calls: string[] = [];
    const host: WorkflowsPageHost = {
      findDraft: async (id) => drafts.find((entry) => entry.id === id),
      setSeed: (seed) => calls.push(`seed:${seed ? seed.draft.name : "none"}`),
      setActionError: (message) => calls.push(`error:${message}`),
      setUsing: (using) => calls.push(`using:${using?.id ?? "none"}`),
      setCopied: (copied) => calls.push(`copied:${copied?.id ?? "none"}`),
      setCreating: (creating) => calls.push(`creating:${creating}`),
      setEditing: (editing) =>
        calls.push(`editing:${editing ? (editing.saved?.id ?? editing.initial.name) : "none"}`),
      setView: (view) => calls.push(`view:${view}`),
      setSelected: (id) => calls.push(`selected:${id}`),
      act: (request) => calls.push(`act:${request.action}`),
      refresh: () => calls.push("refresh"),
    };
    return { calls, actions: workflowsPageActions(host) };
  }

  it("opens the wizard blank, from a template or from a past run", () => {
    const { calls, actions } = page();
    actions.newWorkflow();
    actions.template(template).use();
    actions.record(record).copy();
    actions.created(record);
    expect(calls).toEqual([
      "using:none",
      "copied:none",
      "creating:true",
      `using:${template.id}`,
      "copied:none",
      "creating:true",
      "using:none",
      `copied:${record.id}`,
      "creating:true",
      "creating:false",
      "copied:none",
      "using:none",
      "seed:none",
      `selected:${record.id}`,
    ]);
  });

  it("opens a workflow or the wizard with another page's tasks, and reports what started", async () => {
    const { calls, actions } = page();
    const linked: string[] = [];
    const seed = {
      draft: { name: "Inbox", tasks: filledTasks },
      nonce: 1,
      project: { projectId: "7b0f3c1e-2d4a-4e5b-9c6d-1a2b3c4d5e6f", databaseEpoch: 1 },
      created: async (started: WorkflowRecord) => {
        linked.push(started.id);
      },
    };
    actions.requested(seed);
    expect(calls).toEqual([
      "editing:none",
      "copied:none",
      "using:none",
      "seed:Inbox",
      "selected:null",
      "creating:true",
    ]);
    calls.length = 0;
    actions.created(record, seed);
    expect(linked).toEqual([record.id]);
    expect(calls).not.toContain(expect.stringMatching(/^error:/));

    calls.length = 0;
    actions.created(record, {
      ...seed,
      created: async () => {
        throw new Error("This spec changed.");
      },
    });
    await expect
      .poll(() => calls.at(-1))
      .toBe("error:The workflow started, but its source could not record it. This spec changed.");

    calls.length = 0;
    actions.requested({ id: record.id, nonce: 2 });
    expect(calls).toEqual([
      "editing:none",
      "copied:none",
      "using:none",
      "seed:none",
      "creating:false",
      "view:1",
      `selected:${record.id}`,
    ]);
  });

  it("opens a chat's draft in the wizard fixed to its project, and deletes it", async () => {
    const { calls, actions } = page([saved]);
    actions.requested({ draftId: saved.id, nonce: 3 });
    await expect.poll(() => calls.at(-1)).toBe("creating:true");
    expect(calls).toEqual([
      "editing:none",
      "copied:none",
      "using:none",
      "seed:From chat",
      "selected:null",
      "creating:true",
    ]);
    calls.length = 0;
    actions.requested({ draftId: randomDraft, nonce: 4 });
    await expect.poll(() => calls.at(-1)).toBe("view:1");
    expect(calls).toContain("error:That draft was started or deleted.");

    calls.length = 0;
    actions.draft(saved).open();
    actions.draft(saved).remove();
    expect(calls).toEqual(["seed:From chat", "selected:null", "creating:true", "act:deleteDraft"]);
    expect(workflowDraftSeed(saved)).toMatchObject({
      draftId: saved.id,
      draft: { name: "From chat" },
    });
    const row = renderToStaticMarkup(
      <table>
        <tbody>
          <WorkflowDraftRow draft={saved} busy={false} row={actions.draft(saved)} />
        </tbody>
      </table>,
    );
    expect(row).toContain("Open draft From chat");
    expect(row).toContain("Delete draft From chat");
    expect(row).toContain("Chat");
  });

  it("opens the template editor, saves and deletes", () => {
    const { calls, actions } = page();
    actions.newTemplate();
    actions.template(template).edit();
    actions.record(record).saveAsTemplate();
    actions.closeEditor();
    actions.templateSaved();
    actions.template(template).remove();
    actions.record(record).open();
    actions.closeForm();
    expect(calls).toEqual([
      "editing:",
      `editing:${template.id}`,
      "editing:Fix A-1",
      "editing:none",
      "editing:none",
      "view:0",
      "refresh",
      "act:deleteTemplate",
      `selected:${record.id}`,
      "creating:false",
      "copied:none",
      "using:none",
    ]);
  });

  it("renders template and history rows with their actions", () => {
    const { actions } = page();
    const templateRow = renderToStaticMarkup(
      <table>
        <tbody>
          <WorkflowTemplateRow entry={template} busy={false} row={actions.template(template)} />
          <WorkflowTemplateRow entry={neverRun} busy row={actions.template(template)} />
        </tbody>
      </table>,
    );
    expect(templateRow).toContain("Use template Fix {{ticket}}");
    expect(templateRow).toContain("/work/repo");
    expect(templateRow).toContain("Not run yet");
    const historyRow = renderToStaticMarkup(
      <table>
        <tbody>
          <WorkflowHistoryRow
            entry={record}
            busy={false}
            provider="Claude"
            row={actions.record(record)}
          />
          <WorkflowHistoryRow
            entry={{ ...record, stopPending: true }}
            busy
            provider="Claude"
            row={actions.record(record)}
          />
        </tbody>
      </table>,
    );
    expect(historyRow).toContain("Save Fix A-1 as a template");
    expect(historyRow).toContain("Edit a copy");
    expect(historyRow).toContain("Stop acknowledgement pending");
  });
});

describe("template reads and fills", () => {
  const failing = {
    workflow: async () => {
      throw new Error("Private state changed");
    },
  };

  it("reads templates or reports why it could not", async () => {
    expect(
      await readWorkflowTemplates({ workflow: async () => ({ templates: [template] }) }),
    ).toEqual({ templates: [template] });
    expect(await readWorkflowTemplates(failing)).toEqual({ error: "Private state changed." });
  });

  it("offers a template's last repository only when it has one", async () => {
    const requests: unknown[] = [];
    const api = {
      workflow: async (request: unknown) => {
        requests.push(request);
        return { token: "t", label: "/work/repo" };
      },
    };
    expect(await offerTemplateRepository(api, "form", template)).toEqual({
      token: "t",
      label: "/work/repo",
    });
    expect(requests).toEqual([
      { action: "templateRepository", formId: "form", templateId: template.id },
    ]);
    expect(await offerTemplateRepository(api, "form", undefined)).toBeNull();
    expect(await offerTemplateRepository(api, "form", neverRun)).toBeNull();
    expect(await offerTemplateRepository(failing, "form", template)).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it("applies a fill to the wizard or keeps the operator on Parameters", () => {
    const run = (
      values: Record<string, string>,
      tasks = draft.tasks,
      rendered: string | null = null,
    ) => {
      const calls: string[] = [];
      const ref = { current: rendered };
      applyWorkflowTemplateFill(
        {
          template,
          values,
          draft: { ...draft, tasks },
          rendered: ref,
          titleOwned: { current: false },
          setEditsAtRisk: (risk) => calls.push(`risk:${risk}`),
          setError: (message) => calls.push(`error:${message}`),
          change: (next) => calls.push(`change:${next.name}`),
          setStep: (step) => calls.push(`step:${step}`),
        },
        false,
      );
      return { calls, rendered: ref.current };
    };
    const applied = run({ ticket: "A-1" });
    expect(applied.calls).toEqual(["risk:false", "change:Fix A-1", "error:", "step:2"]);
    expect(run({}).calls).toEqual(["risk:false", "error:Ticket is required."]);
    expect(
      run({ ticket: "A-1" }, [{ ...filledTask, verify: "Edited" }], applied.rendered).calls,
    ).toEqual(["risk:true"]);
  });

  it("chooses, fills and hand-edits a scheduled job's template tasks", () => {
    const use = {
      templateId: template.id,
      templateName: template.name,
      templateRevision: 3,
      values: { ticket: "A-1" },
      modified: false,
    };
    expect(chooseScheduledTemplate([template], template.id, use)).toEqual({
      chosen: template.id,
      values: { ticket: "A-1", area: "", notes: "none" },
    });
    expect(chooseScheduledTemplate([template], template.id, undefined).values.ticket).toBe("");
    expect(chooseScheduledTemplate([template], "", use)).toEqual({ chosen: "", values: {} });
    const action = {
      type: "workflow" as const,
      provider: "claude",
      baseBranch: "main",
      tasks: draft.tasks,
      repairs: 2,
      retries: 2,
      autoApprove: true,
    };
    const filled = fillScheduledAction(action, template, { ticket: "A-1" });
    if (!("action" in filled)) throw new Error(filled.error);
    expect(filled.action).toMatchObject({ repairs: 1, tasks: filledTasks, template: use });
    expect(fillScheduledAction(action, template, {})).toEqual({ error: "Ticket is required." });
    expect(editScheduledTasks(filled.action, draft.tasks).template?.modified).toBe(true);
    expect(editScheduledTasks(action, filledTasks)).toEqual({ ...action, tasks: filledTasks });
  });
});
