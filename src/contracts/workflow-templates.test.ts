import { expect, it } from "vitest";
import {
  parameterizeWorkflowTemplate,
  renderWorkflowTemplate,
  type WorkflowTemplateFields,
  workflowTemplateDefaults,
  workflowTemplateFieldsSchema,
  workflowTemplateMatches,
  workflowTemplateParameterKey,
  workflowTemplateValueIssues,
  workflowTemplateWarnings,
} from "./workflow-templates.js";

function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new Error("Missing fixture entry");
  return value;
}

const template: WorkflowTemplateFields = {
  name: "Fix {{ticket}}",
  description: "",
  parameters: [
    { key: "ticket", label: "Ticket", type: "text", required: true },
    { key: "area", label: "Area", type: "choice", required: false, options: ["api", "ui"] },
    { key: "notes", label: "Notes", type: "multiline", required: false, default: "none" },
  ],
  tasks: [
    {
      name: "Repair {{ ticket }}",
      instructions: "Fix {{ticket}} in {{area}}. Notes: {{notes}}. Keep ${{ secrets.TOKEN }}.",
      verify: "Confirm {{ticket}} and leave {{unknown}} and ${{ticket}} alone.",
      checks: ["npm test -- {{ticket}}"],
    },
  ],
};

it("fills only declared parameters and leaves other braces as written", () => {
  const result = renderWorkflowTemplate(template, { ticket: "PROJ-1", area: "api" });
  expect(result).toEqual({
    ok: true,
    name: "Fix PROJ-1",
    tasks: [
      {
        name: "Repair PROJ-1",
        instructions: "Fix PROJ-1 in api. Notes: none. Keep ${{ secrets.TOKEN }}.",
        verify: "Confirm PROJ-1 and leave {{unknown}} and ${{ticket}} alone.",
        checks: ["npm test -- PROJ-1"],
      },
    ],
  });
});

it("never expands a placeholder that arrives inside a value", () => {
  const result = renderWorkflowTemplate(template, { ticket: "{{notes}}", area: "ui" });
  expect(result.ok && result.tasks[0]?.name).toBe("Repair {{notes}}");
});

it("reports value problems against the parameter responsible", () => {
  expect(workflowTemplateValueIssues(template.parameters, { area: "db", extra: "x" })).toEqual([
    { message: '"extra" is not a parameter of this template.' },
    { parameter: "ticket", message: "Ticket is required." },
    { parameter: "area", message: "Area must be one of its listed options." },
  ]);
  expect(workflowTemplateValueIssues(template.parameters, { ticket: "a\nb" })).toEqual([
    { parameter: "ticket", message: "Ticket must be a single line." },
  ]);
  expect(renderWorkflowTemplate(template, {})).toEqual({
    ok: false,
    issues: [{ parameter: "ticket", message: "Ticket is required." }],
  });
});

it("names the task and parameter when a filled-in field breaks a limit", () => {
  const result = renderWorkflowTemplate(template, { ticket: "x".repeat(200) });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.issues).toContainEqual({
    parameter: "ticket",
    message: "Task 1 name is 207 characters after filling in ticket; the limit is 160.",
  });
  const blank = renderWorkflowTemplate(
    {
      ...template,
      name: "{{notes}}",
      parameters: [{ ...at(template.parameters, 2), default: "" }],
    },
    {},
  );
  expect(!blank.ok && blank.issues[0]?.message).toBe(
    "The workflow name is empty after filling in notes.",
  );
});

it("warns about undeclared placeholders and unused parameters without refusing them", () => {
  expect(
    workflowTemplateWarnings({
      ...template,
      parameters: [
        ...template.parameters,
        { key: "spare", label: "S", type: "text", required: false },
      ],
    }),
  ).toEqual([
    "{{unknown}} is not a parameter, so it stays in the text exactly as written.",
    'Parameter "spare" is not used by any task.',
  ]);
});

it("turns a literal into a parameter everywhere it appears", () => {
  const plain: WorkflowTemplateFields = {
    name: "Fix PROJ-9",
    description: "",
    parameters: [],
    tasks: [
      { name: "Repair PROJ-9", instructions: "See PROJ-9.", verify: "Check", checks: ["t PROJ-9"] },
    ],
  };
  const made = parameterizeWorkflowTemplate(plain, " PROJ-9 ", "ticket");
  expect(made?.replaced).toBe(4);
  expect(made?.template.name).toBe("Fix {{ticket}}");
  expect(made?.template.parameters).toEqual([
    { key: "ticket", label: "Ticket", type: "text", required: true, default: "PROJ-9" },
  ]);
  expect(workflowTemplateFieldsSchema.safeParse(made?.template).success).toBe(true);
  expect(parameterizeWorkflowTemplate(plain, "absent", "ticket")).toBeNull();
  expect(parameterizeWorkflowTemplate(plain, "PROJ-9", "Bad Name")).toBeNull();
  expect(
    parameterizeWorkflowTemplate((made as NonNullable<typeof made>).template, "Fix", "ticket"),
  ).toBeNull();
});

it("suggests unique parameter names and starting values", () => {
  expect(workflowTemplateParameterKey("PROJ-142 title!", [])).toBe("proj_142_title");
  expect(workflowTemplateParameterKey("123", ["value"])).toBe("value_2");
  expect(workflowTemplateDefaults(template.parameters, { ticket: "kept" })).toEqual({
    ticket: "kept",
    area: "",
    notes: "none",
  });
});

it("recognizes tasks that are exactly what the template produces", () => {
  const rendered = renderWorkflowTemplate(template, { ticket: "A-1" });
  if (!rendered.ok) throw new Error("expected a rendering");
  expect(workflowTemplateMatches(template, { ticket: "A-1" }, rendered.tasks)).toBe(true);
  expect(workflowTemplateMatches(template, { ticket: "A-2" }, rendered.tasks)).toBe(false);
  expect(workflowTemplateMatches(template, {}, rendered.tasks)).toBe(false);
});

it("rejects duplicate parameter names and choices without options", () => {
  const twice = {
    ...template,
    parameters: [at(template.parameters, 0), at(template.parameters, 0)],
  };
  expect(workflowTemplateFieldsSchema.safeParse(twice).success).toBe(false);
  const bare = {
    ...template,
    parameters: [{ key: "area", label: "Area", type: "choice", required: true }],
  };
  expect(workflowTemplateFieldsSchema.safeParse(bare).success).toBe(false);
});

const repeated: WorkflowTemplateFields = {
  name: "Migrate {{services}}",
  description: "",
  parameters: [{ key: "services", label: "Services", type: "list", required: true }],
  tasks: [
    { name: "Plan", instructions: "Plan for:\n{{services}}", verify: "A plan exists.", checks: [] },
    {
      name: "Migrate {{services}}",
      instructions: "Move {{services}} to the new client.",
      verify: "{{services}} builds.",
      checks: ["npm test -- {{services}}"],
      repeat: "services",
    },
    { name: "Wrap up", instructions: "Summarize.", verify: "A summary exists.", checks: [] },
  ],
};

it("repeats a task once for each item of a list, in order", () => {
  const result = renderWorkflowTemplate(repeated, { services: " api \n\nweb\r\nworker\n" });
  if (!result.ok) throw new Error("Expected the template to fill");
  expect(result.name).toBe("Migrate api, web, worker");
  expect(result.tasks.map((task) => task.name)).toEqual([
    "Plan",
    "Migrate api",
    "Migrate web",
    "Migrate worker",
    "Wrap up",
  ]);
  expect(at(result.tasks, 0).instructions).toBe("Plan for:\napi\nweb\nworker");
  expect(at(result.tasks, 2)).toEqual({
    name: "Migrate web",
    instructions: "Move web to the new client.",
    verify: "web builds.",
    checks: ["npm test -- web"],
  });
  expect(workflowTemplateMatches(repeated, { services: "api\nweb\nworker" }, result.tasks)).toBe(
    true,
  );
  expect(workflowTemplateMatches(repeated, { services: "api\nweb" }, result.tasks)).toBe(false);
});

it("names the item when a repeated task breaks a limit, and bounds the task count", () => {
  const long = "x".repeat(200);
  const result = renderWorkflowTemplate(repeated, { services: `api\n${long}` });
  expect(result).toMatchObject({ ok: false });
  if (result.ok) throw new Error("Expected issues");
  expect(result.issues.map((issue) => issue.message)).toContain(
    `Task 2 for "${long}" name is 208 characters after filling in services; the limit is 160.`,
  );

  const many = Array.from({ length: 99 }, (_, index) => `s${index}`).join("\n");
  const tooMany = renderWorkflowTemplate({ ...repeated, name: "Migrate" }, { services: many });
  expect(tooMany).toEqual({
    ok: false,
    issues: [{ message: "The template produces more than 100 tasks. Shorten the list." }],
  });
  expect(
    workflowTemplateValueIssues(repeated.parameters, {
      services: Array.from({ length: 101 }, (_, index) => `s${index}`).join("\n"),
    }),
  ).toEqual([{ parameter: "services", message: "Services has more than 100 items." }]);

  const optional: WorkflowTemplateFields = {
    ...repeated,
    name: "Migrate",
    parameters: [{ key: "services", label: "Services", type: "list", required: false }],
    tasks: [at(repeated.tasks, 1)],
  };
  expect(renderWorkflowTemplate(optional, {})).toEqual({
    ok: false,
    issues: [{ message: "The template produces no tasks. Add at least one item to its list." }],
  });
});

it("accepts a repeat only for a list parameter and warns when the item is unused", () => {
  expect(workflowTemplateFieldsSchema.safeParse(repeated).success).toBe(true);
  const text: WorkflowTemplateFields = {
    ...repeated,
    parameters: [{ key: "services", label: "Services", type: "text", required: true }],
  };
  expect(workflowTemplateFieldsSchema.safeParse(text).success).toBe(false);
  expect(
    workflowTemplateFieldsSchema.safeParse({
      ...repeated,
      tasks: [{ ...at(repeated.tasks, 1), repeat: "missing" }],
    }).success,
  ).toBe(false);

  expect(workflowTemplateWarnings(repeated)).toEqual([]);
  const unused: WorkflowTemplateFields = {
    ...repeated,
    name: "Migrate",
    tasks: [
      { name: "Same", instructions: "Do it.", verify: "Done.", checks: [], repeat: "services" },
    ],
  };
  expect(workflowTemplateWarnings(unused)).toEqual([
    "Task 1 repeats for each services but never uses {{services}}, so every copy is the same.",
  ]);

  const made = parameterizeWorkflowTemplate(repeated, "new client", "client");
  expect(made?.template.tasks[1]?.repeat).toBe("services");
});
