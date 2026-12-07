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
