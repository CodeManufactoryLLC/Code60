import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  type AllProjectTasks,
  FACTORY_DEFAULT_SETTINGS,
  type Factory,
  type OrchestrationChat,
  type ProjectTask,
} from "../../../bridge/index.js";
import { factoryLine, type LineGroup, withProviders } from "./factory-line.js";
import { FactoryLineStage } from "./factory-line-view.js";

/** Opens no web link: these tests do not follow a pull request to GitHub. */
const noLink = async () => true;

const settings = FACTORY_DEFAULT_SETTINGS;
const on: Factory = { enabled: true, revision: 1, settings, items: [] };
const off: Factory = { enabled: false, revision: 1, settings, items: [] };

const projects = [
  { id: "app", path: "/code/app", active: true, loaded: true },
  { id: "other", path: "/code/other", active: false, loaded: true },
];

function task(
  name: string,
  status: string,
  position: number,
  updatedAt = "2026-12-01T00:00:00.000Z",
): ProjectTask {
  return {
    id: `${name}-task`,
    specId: `${name}-spec`,
    name,
    status,
    tags: [],
    position,
    revision: 1,
    createdAt: updatedAt,
    updatedAt,
  } as ProjectTask;
}

function line(boards: Record<string, ProjectTask[]>): AllProjectTasks {
  return {
    boards: Object.entries(boards).map(([projectId, tasks]) => ({ projectId, tasks })),
    omitted: 0,
  };
}

const rowsOf = (groups: LineGroup[], stage: string) =>
  groups.find((group) => group.stage === stage)?.rows ?? [];
const queuedTitles = (groups: LineGroup[]) =>
  rowsOf(groups, "factory-queued").map((row) => row.title);

describe("Factory line Queued order", () => {
  it("lists queued specs in queue position order, not by when they changed", () => {
    const groups = factoryLine(
      line({
        app: [
          task("Third", "factory-queued", 2, "2026-12-09T00:00:00.000Z"),
          task("First", "factory-queued", 0, "2026-12-01T00:00:00.000Z"),
          task("Second", "factory-queued", 1, "2026-12-05T00:00:00.000Z"),
        ],
      }),
      projects,
    );
    expect(queuedTitles(groups)).toEqual(["First", "Second", "Third"]);
  });

  it("keeps an edited spec in its place", () => {
    const before = [
      task("First", "factory-queued", 0),
      task("Second", "factory-queued", 1),
      task("Third", "factory-queued", 2),
    ];
    // Editing Second changes its revision and time, not its position.
    const edited = before.map((entry) =>
      entry.name === "Second"
        ? { ...entry, revision: 2, updatedAt: "2026-12-17T00:00:00.000Z" }
        : entry,
    );
    expect(queuedTitles(factoryLine(line({ app: edited }), projects))).toEqual(
      queuedTitles(factoryLine(line({ app: before }), projects)),
    );
    expect(queuedTitles(factoryLine(line({ app: edited }), projects))).toEqual([
      "First",
      "Second",
      "Third",
    ]);
  });

  it("shows a moved spec at its new position", () => {
    const before = factoryLine(
      line({
        app: [
          task("First", "factory-queued", 0),
          task("Second", "factory-queued", 1),
          task("Third", "factory-queued", 2),
        ],
      }),
      projects,
    );
    expect(queuedTitles(before)).toEqual(["First", "Second", "Third"]);
    // Third moved to the top: positions are rewritten, nothing else changes.
    const moved = factoryLine(
      line({
        app: [
          task("First", "factory-queued", 1),
          task("Second", "factory-queued", 2),
          task("Third", "factory-queued", 0),
        ],
      }),
      projects,
    );
    expect(queuedTitles(moved)).toEqual(["Third", "First", "Second"]);
  });

  it("keeps each project's queued specs together, in the page's project order", () => {
    const groups = factoryLine(
      line({
        // The second project's board comes first and its specs changed most recently.
        other: [
          task("Login", "factory-queued", 1, "2026-12-10T00:00:00.000Z"),
          task("Signup", "factory-queued", 0, "2026-12-11T00:00:00.000Z"),
        ],
        app: [
          task("Search", "factory-queued", 1),
          task("Inbox", "factory-queued", 0),
          // Same position: the title breaks the tie.
          task("Alerts", "factory-queued", 1),
        ],
      }),
      projects,
    );
    expect(rowsOf(groups, "factory-queued").map((row) => [row.projectId, row.title])).toEqual([
      ["app", "Inbox"],
      ["app", "Alerts"],
      ["app", "Search"],
      ["other", "Signup"],
      ["other", "Login"],
    ]);
  });

  it("keeps every other stage most recently changed first, a stalled spec before the rest", () => {
    const groups = factoryLine(
      line({
        app: [
          task("Old", "factory-building", 0, "2026-12-01T00:00:00.000Z"),
          task("New", "factory-building", 5, "2026-12-03T00:00:00.000Z"),
          task("Mid", "factory-building", 1, "2026-12-02T00:00:00.000Z"),
          task("Done early", "done", 0, "2026-12-01T00:00:00.000Z"),
          task("Done late", "done", 1, "2026-12-04T00:00:00.000Z"),
          task("Stuck", "factory-attention", 9, "2026-11-01T00:00:00.000Z"),
          task("Reviewing", "factory-review", 0, "2026-12-05T00:00:00.000Z"),
        ],
      }),
      projects,
      {
        factories: new Map([
          [
            "app",
            {
              ...on,
              items: [{ taskId: "Stuck-task", specId: "Stuck-spec", stoppedAt: "review" }],
            } as Factory,
          ],
        ]),
      },
    );
    expect(rowsOf(groups, "factory-building").map((row) => row.title)).toEqual([
      "New",
      "Mid",
      "Old",
    ]);
    expect(rowsOf(groups, "done").map((row) => row.title)).toEqual(["Done late", "Done early"]);
    expect(rowsOf(groups, "factory-review").map((row) => row.title)).toEqual([
      "Stuck",
      "Reviewing",
    ]);
  });
});

describe("Factory line Next marker", () => {
  const boards = line({
    app: [
      task("Second", "factory-queued", 1),
      task("First", "factory-queued", 0),
      task("Building", "factory-building", 0),
    ],
    other: [task("Login", "factory-queued", 0), task("Signup", "factory-queued", 1)],
  });
  const marked = (groups: LineGroup[]) =>
    groups
      .flatMap((group) => group.rows)
      .filter((row) => row.next)
      .map((row) => row.title);

  it("marks the first queued spec of each project whose Factory is on", () => {
    const groups = factoryLine(boards, projects, {
      factories: new Map([
        ["app", on],
        ["other", on],
      ]),
    });
    expect(marked(groups)).toEqual(["First", "Login"]);
    // The marked spec is the one the Queued column shows first for its project.
    expect(rowsOf(groups, "factory-queued")[0]?.title).toBe("First");
  });

  it("marks nothing for a project whose Factory is off or not read yet", () => {
    expect(marked(factoryLine(boards, projects))).toEqual([]);
    expect(
      marked(
        factoryLine(boards, projects, {
          factories: new Map([
            ["app", off],
            ["other", on],
          ]),
        }),
      ),
    ).toEqual(["Login"]);
    // The second project's Factory is not read: only the first project's spec is marked.
    expect(marked(factoryLine(boards, projects, { factories: new Map([["app", on]]) }))).toEqual([
      "First",
    ]);
  });

  it("draws the marker as a tag named Next to build, with no action", () => {
    const groups = factoryLine(boards, projects, { factories: new Map([["app", on]]) });
    const queued = groups.find((group) => group.stage === "factory-queued") as LineGroup;
    const html = renderToStaticMarkup(
      <FactoryLineStage group={queued} openLink={noLink} onOpenSpec={() => undefined} />,
    );
    expect(html.match(/aria-label="Next to build"/g)).toHaveLength(1);
    const tag = html.match(/<(\w+)([^>]*aria-label="Next to build"[^>]*)>(.*?)<\/\1>/);
    // A Carbon tag, not a button: it reads "Next" and does nothing.
    expect(tag?.[1]).not.toBe("button");
    expect(tag?.[2]).toContain("cds--tag");
    expect(tag?.[3]).toContain("Next");
    expect(tag?.[3]).not.toContain("<button");
    // The tag sits in the head of the first spec's card, after its title.
    const head = html.slice(html.indexOf("factory-line-spec-head"));
    expect(head.indexOf('aria-label="Next to build"')).toBeGreaterThan(head.indexOf(">First<"));
    expect(head.indexOf('aria-label="Next to build"')).toBeLessThan(head.indexOf(">Second<"));
  });

  it("draws no Next tag when the Factory is off", () => {
    const groups = factoryLine(boards, projects, { factories: new Map([["app", off]]) });
    const queued = groups.find((group) => group.stage === "factory-queued") as LineGroup;
    const html = renderToStaticMarkup(
      <FactoryLineStage group={queued} openLink={noLink} onOpenSpec={() => undefined} />,
    );
    expect(html).toContain(">First<");
    expect(html).not.toContain("Next to build");
  });
});

describe("Factory line providers", () => {
  const providers = [
    { id: "claude", name: "Claude Code", ready: true },
    { id: "codex", name: "Codex", ready: true },
  ];
  const named = (stage: string, item: Factory["items"][number], factory: Partial<Factory> = {}) => {
    const groups = factoryLine(line({ app: [task("Login", stage, 0)] }), projects);
    const factories = new Map([
      ["app", { ...on, providers, defaultProvider: "claude", ...factory, items: [item] }],
    ]);
    return rowsOf(withProviders(groups, factories), stage)[0]?.provider?.name;
  };
  const item = { taskId: "Login-task", specId: "Login-spec" };

  it("uses the Work Owner's logo before queueing and the default if there is no owner", () => {
    const groups = factoryLine(line({ app: [task("Login", "ready", 0)] }), projects);
    const logo = (chats: OrchestrationChat[]) =>
      rowsOf(withProviders(groups, new Map(), { defaultAgent: "claude", chats }), "ready")[0]
        ?.providerLogo?.logo;
    const owner = { spec: { id: item.specId }, run: { agent: "codex" } } as OrchestrationChat;
    expect(logo([owner])).toBe("codex");
    expect(logo([{ ...owner, archived: true }])).toBe("claude");
    expect(logo([])).toBe("claude");
  });

  it("names no provider when a spec builds with the Factory's usual one", () => {
    expect(named("factory-queued", item)).toBeUndefined();
    expect(named("factory-building", { ...item, builtWith: "claude" })).toBeUndefined();
    const setting = { settings: { ...settings, provider: "codex" } };
    expect(named("factory-building", { ...item, builtWith: "codex" }, setting)).toBeUndefined();
  });

  it("shows a pinned model and reasoning even with the usual provider", () => {
    const pinned = {
      ...item,
      provider: "claude",
      modelSettings: [
        { configId: "model", category: "model", value: "two" },
        { configId: "effort", category: "thought_level", value: "high" },
      ],
    } satisfies Factory["items"][number];
    expect(named("factory-queued", pinned)).toBe("Claude Code, two, reasoning high");
    expect(
      named("factory-queued", item, {
        settings: { ...settings, provider: "claude", modelSettings: pinned.modelSettings },
      }),
    ).toBe("Claude Code, two, reasoning high");
    expect(named("factory-building", { ...pinned, builtWith: "claude" })).toBe(
      "Claude Code, two, reasoning high",
    );
  });

  it("names the provider a spec chose, or a build started with, when it differs", () => {
    expect(named("factory-queued", { ...item, provider: "codex" })).toBe("Codex");
    expect(named("factory-building", { ...item, builtWith: "codex" })).toBe("Codex");
    // A queued spec goes by what it would start with now, not by its last build.
    expect(named("factory-queued", { ...item, builtWith: "codex" })).toBeUndefined();
  });
});

describe("Working agents on Factory cards", () => {
  it.each([0, 1, 3])(
    "shows the icon and %i with words only in the tooltip and accessible name",
    (count) => {
      const workingAgents = new Map([["Other-spec", 4]]);
      if (count) workingAgents.set("Login-spec", count);
      const groups = factoryLine(line({ app: [task("Login", "ready", 0)] }), projects, {
        workingAgents,
      });
      const group = groups.find((entry) => entry.stage === "ready") as LineGroup;
      const html = renderToStaticMarkup(
        <FactoryLineStage group={group} openLink={noLink} onOpenSpec={() => undefined} />,
      );
      const label = `${count} ${count === 1 ? "agent" : "agents"} currently working`;
      expect(html).toContain(`aria-label="${label}" title="${label}"`);
      const indicator = html.match(/class="factory-line-agents"[^>]*>(.*?)<\/span>/)?.[1];
      expect(indicator).toContain("<svg");
      expect(indicator).toMatch(new RegExp(`^<svg[^>]*>.*</svg>${count}$`));
    },
  );
});
