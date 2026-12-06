import type { OpenSpecDocument, OpenSpecTaskList } from "../../../bridge/index.js";

/**
 * Tolerant OpenSpec markdown parsing (`### Requirement:`, `#### Scenario:`, and `## ADDED`,
 * `MODIFIED`, `REMOVED` or `RENAMED Requirements` delta sections). Text this parser does not
 * recognise stays in `preamble` or `text` so the view can still show it.
 */

type Requirement = OpenSpecDocument["requirements"][number];
type Scenario = Requirement["scenarios"][number];
type DeltaSection = OpenSpecDocument["deltas"][number];
type DeltaOperation = DeltaSection["operation"];
type Task = OpenSpecTaskList["tasks"][number];

const DELTA = /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/i;
const REQUIREMENT = /^###\s+Requirement:\s*(.+?)\s*$/;
const SCENARIO = /^####\s+Scenario:\s*(.+?)\s*$/;
const TASK = /^\s*[-*]\s+\[( |x|X)\]\s+(?:(\d+(?:\.\d+)*)\.?\s+)?(.*)$/;
const H1 = /^#\s+(.+?)\s*$/;
const H2 = /^##\s+(.+?)\s*$/;

/** Splits on fenced code blocks so headings inside them are left alone. */
function lines(markdown: string): { text: string; fenced: boolean }[] {
  let fenced = false;
  return markdown
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((text) => {
      const fence = /^\s*(```|~~~)/.test(text);
      const result = { text, fenced: fenced || fence };
      if (fence) fenced = !fenced;
      return result;
    });
}

const trimBlock = (text: string[]) => text.join("\n").replace(/^\n+|\n+$/g, "");

export function parseDocument(markdown: string): OpenSpecDocument {
  const spec: OpenSpecDocument = { title: "", preamble: "", requirements: [], deltas: [] };
  const preamble: string[] = [];
  let delta: (DeltaSection & { lines: string[] }) | null = null;
  let requirement: (Requirement & { lines: string[] }) | null = null;
  let scenario: (Scenario & { lines: string[] }) | null = null;

  const closeScenario = () => {
    if (scenario && requirement) {
      requirement.scenarios.push({ name: scenario.name, body: trimBlock(scenario.lines) });
    }
    scenario = null;
  };
  const closeRequirement = () => {
    closeScenario();
    if (requirement) {
      const done = {
        name: requirement.name,
        text: trimBlock(requirement.lines),
        scenarios: requirement.scenarios,
      };
      (delta ? delta.requirements : spec.requirements).push(done);
    }
    requirement = null;
  };
  const closeDelta = () => {
    closeRequirement();
    if (delta)
      spec.deltas.push({
        operation: delta.operation,
        requirements: delta.requirements,
        text: trimBlock(delta.lines),
      });
    delta = null;
  };

  for (const { text, fenced } of lines(markdown)) {
    const deltaMatch = fenced ? null : DELTA.exec(text);
    const requirementMatch = fenced ? null : REQUIREMENT.exec(text);
    const scenarioMatch = fenced ? null : SCENARIO.exec(text);
    if (deltaMatch?.[1]) {
      closeDelta();
      delta = {
        operation: deltaMatch[1].toLowerCase() as DeltaOperation,
        requirements: [],
        text: "",
        lines: [],
      };
    } else if (requirementMatch?.[1]) {
      closeRequirement();
      requirement = { name: requirementMatch[1], text: "", scenarios: [], lines: [] };
    } else if (scenarioMatch?.[1] && requirement) {
      closeScenario();
      scenario = { name: scenarioMatch[1], body: "", lines: [] };
    } else if (!fenced && !spec.title && !delta && !requirement && H1.exec(text)?.[1]) {
      spec.title = H1.exec(text)?.[1] ?? "";
    } else if (!fenced && H2.test(text) && !delta && requirement) {
      // A plain `##` heading ends the current requirement in a main spec.
      closeRequirement();
      preamble.push(text);
    } else if (scenario) scenario.lines.push(text);
    else if (requirement) requirement.lines.push(text);
    else if (delta) delta.lines.push(text);
    else preamble.push(text);
  }
  closeDelta();
  spec.preamble = trimBlock(preamble);
  return spec;
}

export function parseTasks(markdown: string): OpenSpecTaskList {
  const tasks: Task[] = [];
  let section: string | null = null;
  for (const { text, fenced } of lines(markdown)) {
    if (fenced) continue;
    const heading = H2.exec(text);
    if (heading?.[1]) {
      section = heading[1];
      continue;
    }
    const task = TASK.exec(text);
    if (task)
      tasks.push({
        number: task[2] ?? null,
        text: (task[3] ?? "").trim(),
        done: task[1] !== " ",
        section,
      });
  }
  const done = tasks.filter((task) => task.done).length;
  return { tasks, done, total: tasks.length };
}
