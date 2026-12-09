import { FACTORY_COLUMNS, type Factory } from "../../../bridge/index.js";

/** What the page says about a project's Factory, and what its one button does. */
export interface FactorySummary {
  state: string;
  detail: string;
  action: "Turn on" | "Turn off";
  enable: boolean;
}

const names = FACTORY_COLUMNS.map((column) => column.name);
const COLUMN_LIST = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const count = (value: number, word: string) => (value === 1 ? `1 ${word}` : `${value} ${word}s`);

export function factorySummary(factory: Factory): FactorySummary {
  const queued = factory.items.filter((item) => item.approvedRevision !== undefined).length;
  const writing = factory.items.length - queued;
  if (factory.enabled)
    return {
      state: "The Factory is on for this project.",
      detail: `${count(writing, "task")} with a spec in progress and ${count(queued, "task")} with an approved spec. The board keeps the columns ${COLUMN_LIST}; only the Factory moves a task into them.`,
      action: "Turn off",
      enable: false,
    };
  return {
    state: "The Factory is off for this project.",
    detail:
      factory.revision === 0
        ? `Turning it on adds the columns ${COLUMN_LIST} to this project's board.`
        : "The Factory columns stay on the board as ordinary columns. Turning it on locks them again.",
    action: "Turn on",
    enable: true,
  };
}

/** The steps a task takes, for the page's short guide. */
export const FACTORY_STEPS: readonly string[] = [
  "Add a task to the board on the Projects page.",
  "Choose Write spec in the task's More actions. The task moves to Spec, and its spec opens in Specs.",
  "Write the spec with the spec assistant and approve each step.",
  "When you approve the last step, the task moves to Queued. A later change to the spec moves it back to Spec.",
];
