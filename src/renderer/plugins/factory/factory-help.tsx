import { Accordion, AccordionItem } from "@carbon/react";
import {
  FACTORY_LIMITS,
  FACTORY_PROTECTED_PATHS,
  FACTORY_STATUSES,
} from "../../../bridge/index.js";
import { SETTINGS_GROUPS, type SettingsGroup } from "./factory-model.js";

const names = FACTORY_STATUSES.map((entry) => entry.name);
const STATUS_LIST = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const ALWAYS_HELD = FACTORY_PROTECTED_PATHS.map((path) => path.replace(/\/\*\*$/, ""));
const ALWAYS_HELD_LIST = `${ALWAYS_HELD.slice(0, -1).join(", ")} or ${ALWAYS_HELD.at(-1)}`;

/** The stages of a task, in order. Every task follows this sequence. */
export const FACTORY_STAGES: readonly string[] = [
  "Write a spec on the Specs page, or add a task on the Projects page. Every task has one spec, so each creates the other. The task starts in Spec.",
  "Write the spec with the spec assistant and approve each step. When you approve the last step, the task moves to Ready.",
  "On the spec's Plan tab, choose Add To Factory Queue, or choose it in the task's Actions menu on Projects. The task moves to the end of Queued. If the spec changes later, the task moves back to Spec, to be approved and queued again.",
  "On its schedule, the Factory builds the first task in Queued, one task at a time. The task waits in Building. The build runs in a worktree, a separate copy of the project's files on this computer.",
  "When the build finishes, the Factory pushes the task's branch to GitHub with your Git sign-in. It opens a pull request, and the task moves to In review.",
  `A reviewer agent compares the change with the spec. If the reviewer asks for changes, the Factory posts the review on the pull request, repairs the code and pushes the repair. The reviewer then reads the change again, up to the "Reviews per task" limit.`,
  `When the reviewer approves, the task stays in In review. If "Merge pull requests without asking" is on, the Factory merges the pull request. If that setting is off, a person merges it on GitHub.`,
  "After the merge, the task waits in Deploying while the checks run on the merge commit. When the checks pass, the task moves to Done.",
];

interface SettingHelp {
  label: string;
  text: readonly string[];
}

/** Explanations of each setting by its form label, in the groups of the settings form. */
export const FACTORY_SETTING_HELP: Readonly<Record<SettingsGroup, readonly SettingHelp[]>> = {
  build: [
    { label: "Base branch", text: ["The local branch that each build starts from."] },
    {
      label: "Check command",
      text: [
        "A command that every build must pass, such as npm run check. Leave it empty to skip this check.",
      ],
    },
    {
      label: "Minutes between builds",
      text: [
        "The Factory starts the next task in Queued this many minutes after it started the last one.",
      ],
    },
    {
      label: "Build time limit in minutes",
      text: [
        "The Factory stops a build that runs longer than this and moves its task to Needs attention. The checks before a merge have the same limit.",
      ],
    },
    {
      label: "Builds per task",
      text: ["After this many builds of the same spec, the task moves to Needs attention."],
    },
    {
      label: "Let build agents edit files and run commands without asking",
      text: [
        "Nobody can answer the permission requests of a build agent. With this setting off, the Factory denies every request, so most builds fail.",
        "With this setting on, build agents work without asking, inside the worktree of their build.",
      ],
    },
  ],
  review: [
    {
      label: "Reviews per task",
      text: [
        "If the reviewer still asks for changes after this many reviews, the task moves to Needs attention.",
      ],
    },
    {
      label: "Reviewer notes",
      text: [
        "Extra rules for the reviewer of every pull request, such as files that a change must never touch. Leave it empty for no extra rules.",
      ],
    },
  ],
  merge: [
    {
      label: "Merge pull requests without asking",
      text: [
        "With this setting off, a person merges each pull request on GitHub.",
        "With this setting on, the Factory merges a pull request when its latest commit is the one that the reviewer approved. Every check on that commit must pass.",
        "The change must not touch a path that a person must merge. The Factory always follows the branch protection rules on GitHub.",
      ],
    },
    {
      label: "Merge method",
      text: ["Squash, merge or rebase. A merge queue on GitHub uses its own method."],
    },
    {
      label: "Paths a person must merge",
      text: [
        "The Factory never merges a change to these paths. Separate the paths with commas, for example db/migrations, *.lock.",
        `The Factory also never merges a change to ${ALWAYS_HELD_LIST}.`,
      ],
    },
    {
      label: "Require at least one check",
      text: [
        "With this setting on, the Factory merges a pull request only after a check runs on its commit. A task moves to Done only after a check passes on its merge commit.",
        `With this setting off, a task moves to Done when no check starts on its merge commit within ${FACTORY_LIMITS.quietMinutes} minutes.`,
      ],
    },
  ],
};

const GROUP_HELP_TITLES: Readonly<Record<SettingsGroup, string>> = {
  build: "Build settings",
  review: "Review settings",
  merge: "Merge settings",
};

/** The one place on the page for explanations of the Factory and its settings. */
export function FactoryHelp() {
  return (
    <section className="factory-help" aria-labelledby="factory-help-title">
      <h2 id="factory-help-title">Help</h2>
      <Accordion>
        <AccordionItem title="Task stages">
          <ol>
            {FACTORY_STAGES.map((stage) => (
              <li key={stage}>{stage}</li>
            ))}
          </ol>
          <p>The Factory does not deploy or revert changes itself.</p>
        </AccordionItem>
        <AccordionItem title="Needs attention">
          <p>
            A task moves to Needs attention when a step fails or reaches a limit. The step can be a
            build, a push, a review, a repair, a merge or a check.
          </p>
          <p>
            To see the reason, open the project's card. On the Specs tab, the reason appears under
            the task in Needs attention.
          </p>
          <p>
            To stop a build, a review, a repair or a merge, choose Back to Ready on the task. To
            build a task in Needs attention again, choose Back to Ready, then Add To Factory Queue.
          </p>
        </AccordionItem>
        {SETTINGS_GROUPS.map((group) => (
          <AccordionItem key={group} title={GROUP_HELP_TITLES[group]}>
            <dl className="factory-help-terms">
              {FACTORY_SETTING_HELP[group].map(({ label, text }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  {text.map((line) => (
                    <dd key={line}>{line}</dd>
                  ))}
                </div>
              ))}
            </dl>
          </AccordionItem>
        ))}
        <AccordionItem title="Task statuses">
          <p>These task statuses belong to the Factory: {STATUS_LIST}.</p>
          <p>
            A person puts a Ready task in Queued with Add To Factory Queue. From there only the
            Factory moves it. Back to Ready takes a task out of the queue and stops the work of the
            Factory on it.
          </p>
          <p>
            A task can be queued while the project's Factory is off. It waits in Queued until the
            Factory is turned on.
          </p>
        </AccordionItem>
        <AccordionItem title="Branches and clean-up">
          <p>
            The Factory works only while Code60 runs with the project open. It builds each task on
            its own branch: <code>code60/factory-</code> plus the task ID.
          </p>
          <p>
            When a task reaches Done, the Factory removes its worktrees and local branches from this
            computer. The branch on GitHub stays.
          </p>
          <p>
            To delete branches on GitHub after each merge, turn on "Automatically delete head
            branches" in the repository settings on GitHub.
          </p>
        </AccordionItem>
      </Accordion>
    </section>
  );
}
