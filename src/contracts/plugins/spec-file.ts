import { type Actor, actorLabel } from "../agent-message.js";
import {
  SPEC_REQUIREMENT_STATE_LABELS,
  type Spec,
  type SpecContextItem,
  type SpecDesign,
  type SpecPlan,
  type SpecRequirement,
  specRequirementState,
  specStepsApproved,
} from "./specs.js";

/**
 * A spec as a Markdown file in its project's repository, for people to read beside the code it
 * describes. Code60 writes the file and never reads it back: the database keeps the spec.
 *
 * The format is stamped in the file's header. Raise it when a change would mislead a reader or a
 * tool that reads the header, such as a renamed or removed header field.
 */
export const SPEC_FILE_FORMAT = 1;

/** The folder, relative to the repository root, that holds every spec file. */
const SPEC_FILE_FOLDER = ".code60/specs";

/**
 * Where a spec's file goes, relative to the repository root. Named by id only, so renaming a spec
 * keeps its file and its history in Git.
 */
export const specFilePath = (id: string): string => `${SPEC_FILE_FOLDER}/${id}.md`;

/** Characters that start Markdown syntax inside a line; a single-line field shows them as typed. */
const MARKDOWN_PUNCTUATION = /[\\`*_[\]<>#&~|]/g;
const inline = (text: string): string => text.replace(MARKDOWN_PUNCTUATION, "\\$&");

/** A code span that holds `text` whole, whatever backticks it contains. */
function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * Free text a person or the chat wrote, as written: Markdown stays Markdown. Line endings become
 * `\n` and the block loses blank lines at its start and end, so the file is the same on every OS
 * and each block sits one blank line from the next.
 */
const block = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();

/** Who approved, for the header: never "You", which would name whoever reads the file. */
const approver = (actor: Actor): string => (actor.kind === "person" ? "Person" : actorLabel(actor));

/** A header value as a double-quoted string, which YAML and JSON read the same way. */
const quoted = (value: string): string => JSON.stringify(value);

function header(spec: Spec): string[] {
  const approved = specStepsApproved(spec.steps);
  const plan = spec.steps.requirements;
  return [
    "---",
    `code60_spec_format: ${SPEC_FILE_FORMAT}`,
    `id: ${quoted(spec.id)}`,
    `revision: ${spec.revision}`,
    `status: ${approved ? "approved" : "draft"}`,
    ...(approved && plan.approvedAt ? [`approved_at: ${quoted(plan.approvedAt)}`] : []),
    ...(approved && plan.approvedBy ? [`approved_by: ${quoted(approver(plan.approvedBy))}`] : []),
    "---",
  ];
}

const list = (label: string, ids: readonly string[]): string[] =>
  ids.length ? [`- ${label}: ${ids.map(inline).join(", ")}`] : [];

/** Lines of a section: its heading, then each non-empty part, one blank line between parts. */
function section(heading: string, parts: readonly (readonly string[])[]): string[] {
  const filled = parts.filter((part) => part.length > 0);
  return [heading, ...filled.flatMap((part) => ["", ...part])];
}

const notWritten = ["Not written yet."];

function requirementsPart(requirements: readonly SpecRequirement[]): string[][] {
  if (!requirements.length) return [notWritten];
  // Grouped by section, in the order each section first appears, keeping list order inside it.
  const sections = new Map<string, SpecRequirement[]>();
  for (const requirement of requirements)
    sections.set(requirement.section, [...(sections.get(requirement.section) ?? []), requirement]);
  return [...sections].map(([name, items]) =>
    section(
      `### ${inline(name)}`,
      items.map((requirement) =>
        section(`#### ${inline(requirement.id)}: ${inline(requirement.title)}`, [
          [
            `- State: ${SPEC_REQUIREMENT_STATE_LABELS[specRequirementState(requirement)]}`,
            ...list("Depends on", requirement.dependsOn ?? []),
          ],
          [block(requirement.text)],
        ]),
      ),
    ),
  );
}

function designPart(design: SpecDesign | null): string[][] {
  if (!design) return [notWritten];
  return [
    [block(design.summary)],
    ...design.sections.map((item) =>
      section(`### ${inline(item.title)}`, [
        list("Requirements", item.requirementIds),
        item.body.trim() ? [block(item.body)] : [],
      ]),
    ),
  ];
}

function planPart(plan: SpecPlan | null): string[][] {
  if (!plan) return [notWritten];
  return plan.stages.map((stage, index) =>
    section(
      `### Stage ${index + 1}: ${inline(stage.name)}`,
      stage.tasks.map((task) =>
        section(`#### ${inline(task.id)}: ${inline(task.title)}`, [
          [
            `- Lane: ${inline(task.lane)}`,
            ...list("Requirements", task.requirementIds),
            ...list("Needs", task.needs),
          ],
          task.details.trim() ? [block(task.details)] : [],
        ]),
      ),
    ),
  );
}

/** An address as a link a reader can follow, or as code when Markdown cannot hold it as a link. */
const address = (url: string): string => (/^[^\s<>]+$/.test(url) ? `<${url}>` : codeSpan(url));

function contextLine(item: SpecContextItem): string {
  if (item.kind === "note") return `- Note: ${inline(item.title)}`;
  if (item.kind === "file") return `- File: ${codeSpan(item.path)}`;
  if (item.fileOnly) return `- Link: ${inline(item.label ?? item.fileName ?? "Link")}`;
  return `- Link: ${item.label ? `${inline(item.label)} ` : ""}${address(item.url)}`;
}

/**
 * Context is listed, never copied: notes and copied file text can hold what a person never meant
 * to commit, so they stay in Code60.
 */
function contextPart(context: readonly SpecContextItem[]): string[][] {
  if (!context.length) return [];
  return [["The text of notes and files stays in Code60."], context.map(contextLine)];
}

/**
 * The spec as Markdown, ending in one newline. The same spec always gives the same text, so a
 * file changes in Git only when the spec does.
 */
export function specFileMarkdown(spec: Spec): string {
  const context = contextPart(spec.context);
  const lines = [
    ...header(spec),
    "",
    ...section(`# ${inline(spec.title)}`, [
      [
        `> Written by Code60 from spec ${spec.id}, revision ${spec.revision}.`,
        "> Code60 never reads this file, so edits here are lost: change the spec in Code60.",
      ],
      section("## Intent", [spec.intent.trim() ? [block(spec.intent)] : notWritten]),
      section(
        "## Requirements",
        spec.requirementsMarkdown
          ? [[block(spec.requirementsMarkdown)]]
          : requirementsPart(spec.requirements),
      ),
      section(
        "## Design",
        spec.designMarkdown ? [[block(spec.designMarkdown)]] : designPart(spec.design),
      ),
      section("## Plan", spec.planMarkdown ? [[block(spec.planMarkdown)]] : planPart(spec.plan)),
      context.length ? section("## Context", context) : [],
    ]),
  ];
  return `${lines.join("\n")}\n`;
}
