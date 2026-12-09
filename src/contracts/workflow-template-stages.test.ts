import { describe, expect, it } from "vitest";
import { WORKFLOW_LANES, workflowStageProblems } from "./workflow-stages.js";
import {
  renderWorkflowTemplate,
  type WorkflowTemplateFields,
  type WorkflowTemplateFilledTask,
  workflowTemplateFieldsSchema,
  workflowTemplateMatches,
} from "./workflow-templates.js";
import { workflowDraftSchema } from "./workflows.js";

const once = (name: string) => ({ name, instructions: "Do it.", verify: "Done.", checks: [] });
const each = (together: boolean) => ({
  name: "Migrate {{services}}",
  instructions: "Move {{services}}.",
  verify: "{{services}} builds.",
  checks: [],
  repeat: "services",
  ...(together ? { repeatTogether: true } : {}),
});
const services = { key: "services", label: "Services", type: "list", required: false } as const;

/** A template without stages whose middle task repeats at the same time. */
const together: WorkflowTemplateFields = {
  name: "Migrate",
  description: "",
  parameters: [services],
  tasks: [once("Plan"), each(true), once("Wrap up")],
};

/** A template with stages: two tasks share stage 1, the copies sit in stage 2. */
const staged: WorkflowTemplateFields = {
  name: "Migrate",
  description: "",
  parameters: [services],
  tasks: [
    { ...once("Plan"), id: "T1", stage: 1, lane: "Lane A", needs: [] },
    { ...once("Audit"), id: "T2", stage: 1, lane: "Lane B", needs: [] },
    { ...each(true), id: "T3", stage: 2, lane: "Lane A", needs: ["T1"] },
    { ...once("Wrap up"), id: "T4", stage: 3, lane: "Lane A", needs: ["T3"] },
  ],
};

/** The same template with copies that run one after another. */
const sequence: WorkflowTemplateFields = {
  ...staged,
  tasks: staged.tasks.map(({ repeatTogether: _, ...task }) => task),
};

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => `s${index + 1}`).join("\n");

function filled(template: WorkflowTemplateFields, list: string): WorkflowTemplateFilledTask[] {
  const result = renderWorkflowTemplate(template, { services: list });
  if (!result.ok) throw new Error(result.issues.map((issue) => issue.message).join(" "));
  return result.tasks;
}
const places = (tasks: readonly WorkflowTemplateFilledTask[]) =>
  tasks.map((task) => `${task.id} ${task.stage} ${task.lane}`);

describe("a template task that repeats at the same time", () => {
  it("puts its copies in one stage, each in its own lane", () => {
    const tasks = filled(together, "api\nweb\nworker");
    expect(places(tasks)).toEqual([
      "T1 1 Lane A",
      "T2-1 2 Lane A",
      "T2-2 2 Lane B",
      "T2-3 2 Lane C",
      "T3 3 Lane A",
    ]);
    expect(tasks.map((task) => task.name)).toEqual([
      "Plan",
      "Migrate api",
      "Migrate web",
      "Migrate worker",
      "Wrap up",
    ]);
    expect(tasks.every((task) => task.needs?.length === 0)).toBe(true);
    expect(workflowStageProblems(tasks)).toEqual([]);
  });

  it("fills the following stages once a stage holds every lane, and moves later stages down", () => {
    const tasks = filled(together, items(14));
    const count = (stage: number) => tasks.filter((task) => task.stage === stage).length;
    expect([count(1), count(2), count(3), count(4)]).toEqual([1, 12, 2, 1]);
    expect(tasks.filter((task) => task.stage === 2).map((task) => task.lane)).toEqual(
      WORKFLOW_LANES,
    );
    expect(places(tasks).slice(13)).toEqual(["T2-13 3 Lane A", "T2-14 3 Lane B", "T3 4 Lane A"]);
  });

  it("leaves a template without such a task exactly as before, without stages", () => {
    const plain: WorkflowTemplateFields = {
      ...together,
      tasks: [once("Plan"), each(false), once("Wrap up")],
    };
    expect(filled(plain, "api\nweb")).toEqual([
      once("Plan"),
      { name: "Migrate api", instructions: "Move api.", verify: "api builds.", checks: [] },
      { name: "Migrate web", instructions: "Move web.", verify: "web builds.", checks: [] },
      once("Wrap up"),
    ]);
  });

  it("drops a stage whose list is empty", () => {
    expect(places(filled(together, ""))).toEqual(["T1 1 Lane A", "T3 2 Lane A"]);
  });
});

describe("a template with stages", () => {
  it("keeps each task's lane and gives the copies the free lanes", () => {
    const beside: WorkflowTemplateFields = {
      ...staged,
      tasks: [
        { ...once("Plan"), id: "T1", stage: 1, lane: "Lane A", needs: [] },
        { ...each(true), id: "T2", stage: 1, lane: "Lane C", needs: [] },
      ],
    };
    expect(places(filled(beside, "api\nweb\nworker"))).toEqual([
      "T1 1 Lane A",
      "T2-1 1 Lane C",
      "T2-2 1 Lane D",
      "T2-3 1 Lane E",
    ]);
  });

  it("points a need at every copy of the task it names", () => {
    const tasks = filled(staged, "api\nweb");
    expect(places(tasks)).toEqual([
      "T1 1 Lane A",
      "T2 1 Lane B",
      "T3-1 2 Lane A",
      "T3-2 2 Lane B",
      "T4 3 Lane A",
    ]);
    expect(tasks.map((task) => task.needs)).toEqual([[], [], ["T1"], ["T1"], ["T3-1", "T3-2"]]);
  });

  it("gives copies that run one after another a stage each", () => {
    expect(places(filled(sequence, "api\nweb\nworker"))).toEqual([
      "T1 1 Lane A",
      "T2 1 Lane B",
      "T3-1 2 Lane A",
      "T3-2 3 Lane A",
      "T3-3 4 Lane A",
      "T4 5 Lane A",
    ]);
  });

  it("keeps a need that no copy stands for out of the result", () => {
    const tasks = filled(staged, "");
    expect(places(tasks)).toEqual(["T1 1 Lane A", "T2 1 Lane B", "T4 2 Lane A"]);
    expect(tasks.at(-1)?.needs).toEqual([]);
  });
});

describe("what a filled-in template is refused for", () => {
  it("names the list when the copies need more stages than a workflow holds", () => {
    const wide: WorkflowTemplateFields = {
      ...together,
      tasks: [...Array.from({ length: 10 }, (_, index) => once(`Step ${index + 1}`)), each(true)],
    };
    expect(renderWorkflowTemplate(wide, { services: items(12) }).ok).toBe(true);
    expect(renderWorkflowTemplate(wide, { services: items(25) })).toEqual({
      ok: false,
      issues: [
        {
          parameter: "services",
          message:
            "The template produces 13 stages; the limit is 12. Shorten a list or use fewer tasks.",
        },
      ],
    });
  });

  it("names the list when a task would need more tasks than a workflow allows", () => {
    expect(renderWorkflowTemplate(staged, { services: items(20) }).ok).toBe(true);
    expect(renderWorkflowTemplate(staged, { services: items(21) })).toEqual({
      ok: false,
      issues: [
        {
          parameter: "services",
          message:
            "Task 4 needs 21 tasks after its list is filled in; the limit is 20. Shorten the list.",
        },
      ],
    });
  });

  it("refuses an id that a copy would repeat", () => {
    const clash: WorkflowTemplateFields = {
      ...staged,
      tasks: [
        { ...once("Plan"), id: "T3-1", stage: 1, lane: "Lane A", needs: [] },
        { ...each(true), id: "T3", stage: 2, lane: "Lane A", needs: [] },
      ],
    };
    expect(renderWorkflowTemplate(clash, { services: "api" })).toEqual({
      ok: false,
      issues: [{ message: "Each task id must be unique." }],
    });
  });

  it("refuses an id too long to number its copies, once for all of them", () => {
    const long: WorkflowTemplateFields = {
      ...staged,
      tasks: [{ ...each(true), id: `T${"x".repeat(31)}`, stage: 1, lane: "Lane A", needs: [] }],
    };
    expect(workflowTemplateFieldsSchema.safeParse(long).success).toBe(true);
    expect(renderWorkflowTemplate(long, { services: "api\nweb" })).toEqual({
      ok: false,
      issues: [{ message: "Task 1 has an id too long to number its copies. Shorten the id." }],
    });
  });

  it("starts nothing the engine would refuse, for every list length", () => {
    for (const template of [together, staged, sequence])
      for (let count = 0; count <= 40; count++) {
        const result = renderWorkflowTemplate(template, { services: items(count) });
        if (!result.ok) {
          expect(result.issues.length).toBeGreaterThan(0);
          expect(result.issues.every((issue) => issue.parameter === "services")).toBe(true);
          continue;
        }
        expect(workflowStageProblems(result.tasks)).toEqual([]);
        const draft = workflowDraftSchema.safeParse({
          name: result.name,
          tasks: result.tasks,
          repositoryToken: "22222222-2222-4222-8222-222222222222",
          repairs: 0,
          retries: 0,
          autoApprove: false,
        });
        expect(draft.success, `${count} items`).toBe(true);
      }
  });
});

describe("a saved template", () => {
  it("holds stages and the repeat choice, and refuses what a workflow would refuse", () => {
    expect(workflowTemplateFieldsSchema.safeParse(together).success).toBe(true);
    expect(workflowTemplateFieldsSchema.safeParse(staged).success).toBe(true);
    const sameLane = {
      ...staged,
      tasks: staged.tasks.map((task) => ({ ...task, lane: "Lane A" })),
    };
    expect(workflowTemplateFieldsSchema.safeParse(sameLane).success).toBe(false);
    const runsOnce = { ...together, tasks: [{ ...once("Plan"), repeatTogether: true }] };
    expect(workflowTemplateFieldsSchema.safeParse(runsOnce).success).toBe(false);
  });

  it("no longer matches tasks that were moved to another stage or lane", () => {
    const values = { services: "api\nweb" };
    const tasks = filled(staged, values.services);
    expect(workflowTemplateMatches(staged, values, tasks)).toBe(true);
    const moved = tasks.map((task, index) => (index === 3 ? { ...task, lane: "Lane F" } : task));
    expect(workflowTemplateMatches(staged, values, moved)).toBe(false);
    const flat = tasks.map(({ id: _i, stage: _s, lane: _l, needs: _n, ...task }) => task);
    expect(workflowTemplateMatches(staged, values, flat)).toBe(false);
  });
});
