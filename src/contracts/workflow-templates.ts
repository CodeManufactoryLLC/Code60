import { z } from "zod";
import { workflowRoleSettingsShape } from "./workflow-roles.js";
import {
  isStagedWorkflow,
  WORKFLOW_LANES,
  WORKFLOW_STAGE_LIMITS,
  workflowStageIssues,
  workflowStageProblems,
  workflowTaskPlacementShape,
} from "./workflow-stages.js";

z.config({ jitless: true });

/** Most templates one installation keeps. */
export const WORKFLOW_TEMPLATE_LIMIT = 200;
/** Most parameters one template declares. */
export const WORKFLOW_TEMPLATE_PARAMETER_LIMIT = 20;
const VALUE_LIMIT = 16_000;
/** Most tasks a workflow holds, so also the most a filled-in template may produce. */
const TASK_LIMIT = 100;
const KEY = /^[a-z][a-z0-9_]{0,39}$/;
/**
 * `{{key}}` with optional inner spaces. A `$` or `\` directly before the braces keeps the text
 * literal, so expressions such as `${{ secrets.TOKEN }}` are never read as placeholders.
 */
const PLACEHOLDER = /(?<![$\\])\{\{\s*([a-z][a-z0-9_]{0,39})\s*\}\}/g;

const parameterKeySchema = z.string().regex(KEY, "Use lowercase letters, digits and underscores");
/** Mirrors `workflowTaskSchema`; a template task may hold placeholders in every text field. */
const templateTaskSchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  instructions: z.string().trim().min(1).max(65_536),
  verify: z.string().trim().min(1).max(65_536),
  checks: z.array(z.string().trim().min(1).max(2_000)).max(30),
  /**
   * The `list` parameter this task repeats for: one copy per item, in order, with the
   * parameter's placeholder standing for that item. Absent for a task that runs once.
   */
  repeat: parameterKeySchema.optional(),
  /**
   * With `repeat`: the copies run at the same time, sharing a stage, each in its own lane.
   * Absent or false, they run one after another.
   */
  repeatTogether: z.boolean().optional(),
  /** Where the task sits when the template has stages, as in a workflow (KB-ARCH-017). */
  ...workflowTaskPlacementShape,
});
export type WorkflowTemplateTask = z.infer<typeof templateTaskSchema>;
export const workflowTemplateParameterSchema = z
  .strictObject({
    key: parameterKeySchema,
    label: z.string().trim().min(1).max(80),
    help: z.string().max(400).optional(),
    /** A `list` value holds one item per line. */
    type: z.enum(["text", "multiline", "choice", "list"]),
    required: z.boolean(),
    default: z.string().max(VALUE_LIMIT).optional(),
    /** The allowed values of a `choice` parameter. */
    options: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  })
  .refine((parameter) => parameter.type !== "choice" || (parameter.options?.length ?? 0) > 0, {
    message: "A choice parameter needs at least one option",
  });
export type WorkflowTemplateParameter = z.infer<typeof workflowTemplateParameterSchema>;

const templateSettingsSchema = z.strictObject({
  repairs: z.number().int().min(0).max(30),
  retries: z.number().int().min(0).max(30),
  autoApprove: z.boolean(),
  turnTimeoutMinutes: z.number().int().min(0).max(1_440).optional(),
  workflowTimeoutMinutes: z.number().int().min(0).max(10_080).optional(),
  ...workflowRoleSettingsShape(z.string().trim().min(1).max(128)),
});

/** The fields a person writes. Identity, revision and timestamps belong to the backend. */
export const workflowTemplateFieldsSchema = z
  .strictObject({
    /** Also the name of each workflow started from the template; may hold placeholders. */
    name: z.string().trim().min(1).max(160),
    description: z.string().max(1_000),
    parameters: z.array(workflowTemplateParameterSchema).max(WORKFLOW_TEMPLATE_PARAMETER_LIMIT),
    tasks: z.array(templateTaskSchema).min(1).max(TASK_LIMIT).superRefine(workflowStageIssues),
    settings: templateSettingsSchema.optional(),
  })
  .refine(
    (template) =>
      new Set(template.parameters.map((parameter) => parameter.key)).size ===
      template.parameters.length,
    { message: "Parameter names must be unique" },
  )
  .refine(
    (template) =>
      template.tasks.every(
        (task) =>
          task.repeat === undefined ||
          template.parameters.some(
            (parameter) => parameter.key === task.repeat && parameter.type === "list",
          ),
      ),
    { message: "A task can repeat only for a list parameter" },
  )
  .refine((template) => template.tasks.every((task) => !task.repeatTogether || task.repeat), {
    message: "Only a task that repeats can run its copies at the same time",
  });
export type WorkflowTemplateFields = z.infer<typeof workflowTemplateFieldsSchema>;

export interface WorkflowTemplate extends WorkflowTemplateFields {
  id: string;
  /** Rises by one on every save; a save or delete must name the current revision. */
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** Where the template last started a workflow. Display only; the backend keeps the identity. */
  lastRepositoryLabel?: string;
}

/** Which template and values produced a workflow definition. Evidence, never authority. */
export const workflowTemplateUseSchema = z.strictObject({
  templateId: z.uuid(),
  templateName: z.string().max(160),
  templateRevision: z.number().int().nonnegative(),
  values: z.record(parameterKeySchema, z.string().max(VALUE_LIMIT)),
  /** True when the tasks differ from what the template and values produce. */
  modified: z.boolean(),
});
export type WorkflowTemplateUse = z.infer<typeof workflowTemplateUseSchema>;

/** A task after its placeholders are filled in: an ordinary workflow task. */
export type WorkflowTemplateFilledTask = Omit<WorkflowTemplateTask, "repeat" | "repeatTogether">;
export type WorkflowTemplateValues = Readonly<Record<string, string>>;
type TemplateText = Pick<WorkflowTemplateFields, "name" | "parameters" | "tasks">;
export interface WorkflowTemplateIssue {
  /** The parameter to correct, when one is responsible. */
  parameter?: string;
  message: string;
}
export type WorkflowTemplateRendering =
  | { ok: true; name: string; tasks: WorkflowTemplateFilledTask[] }
  | { ok: false; issues: WorkflowTemplateIssue[] };

/** The value used for a parameter: what was typed, else its default. */
function effectiveValue(parameter: WorkflowTemplateParameter, values: WorkflowTemplateValues) {
  const typed = values[parameter.key] ?? "";
  return typed.trim() ? typed : (parameter.default ?? "");
}

/** The items of a `list` value: its lines, trimmed, without the empty ones. */
export const workflowTemplateListItems = (value: string): string[] =>
  value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);

/** Problems with the values alone, one per parameter at most. */
export function workflowTemplateValueIssues(
  parameters: readonly WorkflowTemplateParameter[],
  values: WorkflowTemplateValues,
): WorkflowTemplateIssue[] {
  const issues: WorkflowTemplateIssue[] = [];
  const known = new Set(parameters.map((parameter) => parameter.key));
  for (const key of Object.keys(values))
    if (!known.has(key)) issues.push({ message: `"${key}" is not a parameter of this template.` });
  for (const parameter of parameters) {
    const value = effectiveValue(parameter, values);
    const issue = (message: string) => issues.push({ parameter: parameter.key, message });
    if (!value.trim()) {
      if (parameter.required) issue(`${parameter.label} is required.`);
    } else if (value.length > VALUE_LIMIT) {
      issue(`${parameter.label} is longer than ${VALUE_LIMIT} characters.`);
    } else if (parameter.type === "text" && /[\r\n]/.test(value)) {
      issue(`${parameter.label} must be a single line.`);
    } else if (parameter.type === "choice" && !parameter.options?.includes(value)) {
      issue(`${parameter.label} must be one of its listed options.`);
    } else if (parameter.type === "list" && workflowTemplateListItems(value).length > TASK_LIMIT) {
      issue(`${parameter.label} has more than ${TASK_LIMIT} items.`);
    }
  }
  return issues;
}

/** The declared parameters a text uses, in first-use order. */
function usedParameters(text: string, declared: ReadonlySet<string>): string[] {
  const used = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER)) {
    const key = match[1] as string;
    if (declared.has(key)) used.add(key);
  }
  return [...used];
}

/**
 * Fill a template's placeholders. Only declared parameters are substituted and each text is
 * scanned once, so a value that itself contains `{{key}}` is never expanded again. The result
 * obeys the same limits as a hand-written workflow; a breach names the task and its parameters.
 */
export function renderWorkflowTemplate(
  template: TemplateText,
  values: WorkflowTemplateValues,
): WorkflowTemplateRendering {
  const issues = workflowTemplateValueIssues(template.parameters, values);
  if (issues.length) return { ok: false, issues };
  const declared = new Set(template.parameters.map((parameter) => parameter.key));
  const lists = new Map<string, string[]>();
  const resolved = new Map<string, { line: string; text: string }>();
  for (const parameter of template.parameters) {
    const value = effectiveValue(parameter, values);
    if (parameter.type !== "list") {
      resolved.set(parameter.key, { line: value, text: value });
      continue;
    }
    // Outside the task that repeats for it, a list reads as all of its items.
    const items = workflowTemplateListItems(value);
    lists.set(parameter.key, items);
    resolved.set(parameter.key, { line: items.join(", "), text: items.join("\n") });
  }
  /** `item` is the list value a repeated task stands for, replacing its own placeholder. */
  type Item = { key: string; value: string } | undefined;
  const check = (where: string, source: string, limit: number, single: boolean, item: Item) => {
    const text = source
      .replace(PLACEHOLDER, (literal, key: string) => {
        if (item?.key === key) return item.value;
        const value = resolved.get(key);
        return value ? (single ? value.line : value.text) : literal;
      })
      .trim();
    const used = usedParameters(source, declared);
    const blame = used.length ? ` after filling in ${used.join(", ")}` : "";
    const parameter = used.length === 1 ? { parameter: used[0] as string } : {};
    if (!text) issues.push({ ...parameter, message: `${where} is empty${blame}.` });
    else if (text.length > limit)
      issues.push({
        ...parameter,
        message: `${where} is ${text.length} characters${blame}; the limit is ${limit}.`,
      });
    else if (single && /[\r\n]/.test(text))
      issues.push({ ...parameter, message: `${where} must be a single line${blame}.` });
    return text;
  };
  const name = check("The workflow name", template.name, 160, true, undefined);
  /** The filled-in copies of each template task, in list order. */
  const copies: FilledText[][] = [];
  let count = 0;
  template.tasks.forEach((task, index) => {
    const items: Item[] =
      task.repeat === undefined
        ? [undefined]
        : (lists.get(task.repeat) ?? []).map((value) => ({ key: task.repeat as string, value }));
    const filled: FilledText[] = [];
    copies.push(filled);
    for (const item of items) {
      // Past the limit nothing more is checked: the count alone is reported below.
      if (count > TASK_LIMIT) return;
      count++;
      const where = item ? `Task ${index + 1} for "${item.value}"` : `Task ${index + 1}`;
      filled.push({
        name: check(`${where} name`, task.name, 160, true, item),
        instructions: check(`${where} instructions`, task.instructions, 65_536, false, item),
        verify: check(`${where} verification criteria`, task.verify, 65_536, false, item),
        checks: task.checks.map((command, line) =>
          check(`${where} check command ${line + 1}`, command, 2_000, true, item),
        ),
      });
    }
  });
  if (!count)
    issues.push({ message: "The template produces no tasks. Add at least one item to its list." });
  else if (count > TASK_LIMIT)
    issues.push({
      message: `The template produces more than ${TASK_LIMIT} tasks. Shorten the list.`,
    });
  if (issues.length) return { ok: false, issues };
  const staged =
    isStagedWorkflow(template.tasks) || template.tasks.some((task) => task.repeatTogether);
  if (!staged) return { ok: true, name, tasks: copies.flat() };
  const placed = placedTemplateTasks(template.tasks, copies);
  return placed.issues.length
    ? { ok: false, issues: placed.issues }
    : { ok: true, name, tasks: placed.tasks };
}

type FilledText = Pick<WorkflowTemplateTask, "name" | "instructions" | "verify" | "checks">;

/** The lanes to try for a task, starting at its own. */
function lanesFrom(lane: string): string[] {
  const at = WORKFLOW_LANES.indexOf(lane);
  return at < 0
    ? [lane, ...WORKFLOW_LANES]
    : [...WORKFLOW_LANES.slice(at), ...WORKFLOW_LANES.slice(0, at)];
}

/**
 * Give every filled-in task its stage, lane, id and needs. A task that runs once keeps its place.
 * Copies that run one after another take one stage each. Copies that run at the same time share
 * a stage, each in its own lane, and fill following stages once a stage holds as many tasks as
 * there are lanes. Later stages move down. A template without stages counts as one stage for
 * each task, so it still runs in its list order.
 */
function placedTemplateTasks(
  source: readonly WorkflowTemplateTask[],
  copies: readonly FilledText[][],
): { tasks: WorkflowTemplateFilledTask[]; issues: WorkflowTemplateIssue[] } {
  const hasStages = isStagedWorkflow(source);
  const base = source.map((task, index) => ({
    id: (hasStages ? task.id : undefined) ?? `T${index + 1}`,
    stage: hasStages ? (task.stage ?? 1) : index + 1,
    lane: (hasStages ? task.lane : undefined) ?? (WORKFLOW_LANES[0] as string),
    needs: hasStages ? (task.needs ?? []) : [],
  }));
  const numbered = (index: number, copy: number) =>
    source[index]?.repeat === undefined ? base[index]?.id : `${base[index]?.id}-${copy + 1}`;
  /** The filled-in ids that stand for each template id. */
  const standsFor = new Map<string, string[]>();
  base.forEach(({ id }, index) => {
    if (!standsFor.has(id))
      standsFor.set(
        id,
        (copies[index] ?? []).map((_, copy) => numbered(index, copy) as string),
      );
  });
  interface Entry {
    index: number;
    copy: number;
    lane: string;
  }
  /** Each row becomes one stage of the workflow. */
  const rows: Entry[][] = [];
  const stages = [...new Set(base.map((place) => place.stage))].sort((a, b) => a - b);
  for (const stage of stages) {
    const group: Entry[][] = [];
    const put = (row: number, index: number, copy: number) => {
      while (group.length <= row) group.push([]);
      const entries = group[row] as Entry[];
      const taken = new Set(entries.map((entry) => entry.lane));
      const own = base[index]?.lane as string;
      const lane = lanesFrom(own).find((candidate) => !taken.has(candidate)) ?? own;
      entries.push({ index, copy, lane });
    };
    const members = base.flatMap((place, index) => (place.stage === stage ? [index] : []));
    // Tasks with a fixed row first, so each keeps its own lane.
    for (const index of members)
      if (!source[index]?.repeatTogether)
        (copies[index] ?? []).forEach((_, copy) => {
          put(copy, index, copy);
        });
    for (const index of members)
      if (source[index]?.repeatTogether)
        (copies[index] ?? []).forEach((_, copy) => {
          const free = group.findIndex((entries) => entries.length < WORKFLOW_LANES.length);
          put(free < 0 ? group.length : free, index, copy);
        });
    for (const entries of group)
      rows.push(entries.sort((a, b) => a.index - b.index || a.copy - b.copy));
  }
  const issues: WorkflowTemplateIssue[] = [];
  const repeated = [...new Set(source.flatMap((task) => (task.repeat ? [task.repeat] : [])))];
  const blame = repeated.length === 1 ? { parameter: repeated[0] as string } : {};
  if (rows.length > WORKFLOW_STAGE_LIMITS.stages)
    issues.push({
      ...blame,
      message: `The template produces ${rows.length} stages; the limit is ${WORKFLOW_STAGE_LIMITS.stages}. Shorten a list or use fewer tasks.`,
    });
  const tasks: WorkflowTemplateFilledTask[] = [];
  rows.forEach((entries, row) => {
    for (const { index, copy, lane } of entries) {
      const id = numbered(index, copy) as string;
      const needs = [
        ...new Set((base[index]?.needs ?? []).flatMap((need) => standsFor.get(need) ?? [need])),
      ];
      if (id.length > WORKFLOW_STAGE_LIMITS.id)
        issues.push({
          message: `Task ${index + 1} has an id too long to number its copies. Shorten the id.`,
        });
      if (needs.length > WORKFLOW_STAGE_LIMITS.needs)
        issues.push({
          ...blame,
          message: `Task ${index + 1} needs ${needs.length} tasks after its list is filled in; the limit is ${WORKFLOW_STAGE_LIMITS.needs}. Shorten the list.`,
        });
      tasks.push({ ...(copies[index]?.[copy] as FilledText), id, stage: row + 1, lane, needs });
    }
  });
  // Whatever is left would be refused at start, so it is refused here, before a workflow exists.
  if (!issues.length) for (const message of workflowStageProblems(tasks)) issues.push({ message });
  // One issue for each message: every copy of a task breaks the same limit the same way.
  const unique = new Map(issues.map((issue) => [issue.message, issue]));
  return { tasks, issues: [...unique.values()] };
}

const templateTexts = (template: Pick<TemplateText, "name" | "tasks">) => [
  template.name,
  ...template.tasks.flatMap((task) => [task.name, task.instructions, task.verify, ...task.checks]),
];

/** Declared parameters that no text uses, and placeholder-shaped names that are not declared. */
export function workflowTemplateWarnings(template: TemplateText): string[] {
  const declared = new Set(template.parameters.map((parameter) => parameter.key));
  const used = new Set<string>();
  const unknown = new Set<string>();
  for (const text of templateTexts(template))
    for (const match of text.matchAll(PLACEHOLDER)) {
      const key = match[1] as string;
      (declared.has(key) ? used : unknown).add(key);
    }
  return [
    ...[...unknown].map(
      (key) => `{{${key}}} is not a parameter, so it stays in the text exactly as written.`,
    ),
    ...template.parameters
      .filter(
        (parameter) =>
          !used.has(parameter.key) && !template.tasks.some((task) => task.repeat === parameter.key),
      )
      .map((parameter) => `Parameter "${parameter.key}" is not used by any task.`),
    ...template.tasks.flatMap((task, index) =>
      task.repeat !== undefined &&
      !usedParameters(
        [task.name, task.instructions, task.verify, ...task.checks].join("\n"),
        new Set([task.repeat]),
      ).length
        ? [
            `Task ${index + 1} repeats for each ${task.repeat} but never uses {{${task.repeat}}}, so every copy is the same.`,
          ]
        : [],
    ),
  ];
}

/** A parameter name suggested from free text, unique among the names already taken. */
export function workflowTemplateParameterKey(label: string, taken: readonly string[]): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^[^a-z]+|_+$/g, "")
      .slice(0, 32) || "value";
  let key = base;
  for (let suffix = 2; taken.includes(key); suffix++) key = `${base}_${suffix}`;
  return key;
}

/**
 * Turn a literal piece of text into a parameter: every occurrence in the name and tasks becomes
 * `{{key}}` and the text becomes the parameter's default. Returns null when nothing matches, the
 * name is invalid or taken, or the template is full.
 */
export function parameterizeWorkflowTemplate<T extends TemplateText>(
  template: T,
  literal: string,
  key: string,
): { template: T; replaced: number } | null {
  const text = literal.trim();
  if (
    !text ||
    !KEY.test(key) ||
    text.length > VALUE_LIMIT ||
    template.parameters.length >= WORKFLOW_TEMPLATE_PARAMETER_LIMIT ||
    template.parameters.some((parameter) => parameter.key === key)
  )
    return null;
  let replaced = 0;
  const swap = (source: string) => {
    const parts = source.split(text);
    replaced += parts.length - 1;
    return parts.join(`{{${key}}}`);
  };
  const next = {
    ...template,
    name: swap(template.name),
    tasks: template.tasks.map((task) => ({
      ...task,
      name: swap(task.name),
      instructions: swap(task.instructions),
      verify: swap(task.verify),
      checks: task.checks.map(swap),
    })),
  };
  if (!replaced) return null;
  const parameter: WorkflowTemplateParameter = {
    key,
    label: key.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase()),
    type: /[\r\n]/.test(text) ? "multiline" : "text",
    required: true,
    default: text,
  };
  return { template: { ...next, parameters: [...template.parameters, parameter] }, replaced };
}

/** The starting values of a template's form: each parameter's default, else empty. */
export function workflowTemplateDefaults(
  parameters: readonly WorkflowTemplateParameter[],
  previous: WorkflowTemplateValues = {},
): Record<string, string> {
  return Object.fromEntries(
    parameters.map((parameter) => [
      parameter.key,
      previous[parameter.key] ?? parameter.default ?? "",
    ]),
  );
}

/** One string for a task list: its texts and where each task sits. Equal lists give equal strings. */
export const workflowTasksSignature = (tasks: readonly WorkflowTemplateFilledTask[]): string =>
  JSON.stringify(
    tasks.map((task) => [
      task.name,
      task.instructions,
      task.verify,
      task.checks,
      task.id ?? null,
      task.stage ?? null,
      task.lane ?? null,
      task.needs ?? [],
    ]),
  );

/** True when a definition's tasks are exactly what the template and values produce. */
export function workflowTemplateMatches(
  template: TemplateText,
  values: WorkflowTemplateValues,
  tasks: readonly WorkflowTemplateFilledTask[],
): boolean {
  const rendered = renderWorkflowTemplate(template, values);
  return rendered.ok && workflowTasksSignature(rendered.tasks) === workflowTasksSignature(tasks);
}
