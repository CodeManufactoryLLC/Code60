import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createHookHarness, elements } from "../../../../test/support/hook-harness.js";
import {
  SPEC_STEPS,
  type Spec,
  type SpecContextItem,
  type SpecStep,
  type SpecSteps,
  type WorkflowRecord,
} from "../../../bridge/index.js";
import { type AdvanceOffer, type TrajectoryPlace, trajectoryPlace } from "../spec-trajectory.js";
import { taskSpecs } from "../spec-work.js";
import { specsApi } from "./specs-api.js";
import { type SpecContextControls, SpecContextPanel } from "./specs-context.js";
import {
  contextRows,
  contextSave,
  contextSize,
  coverageWarnings,
  editContextDraft,
  followPlanRun,
  newContextDraft,
  noteCount,
  PLAN_RUN_POLL_MS,
  type PlanRunState,
  planGrid,
  planRunView,
  requirementRows,
} from "./specs-model.js";
import {
  PlanGrid,
  pagePlay,
  renderSpecDetails,
  SpecList,
  SpecsPage,
  SpecView,
  specContextControls,
} from "./specs-page.js";

// Keep real React for static markup and allow the page test to install its hook harness.
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()) }));

const added = "2026-12-04T09:30:00.000Z";
const note: SpecContextItem = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "note",
  title: "Support call notes",
  text: "Customers miss alerts when the window is hidden.",
  addedAt: added,
  updatedAt: added,
};
const file: SpecContextItem = {
  id: "22222222-2222-4222-8222-222222222222",
  kind: "file",
  path: "docs/alerts.md",
  text: "x".repeat(1234),
  copiedAt: "2026-12-04T09:45:00.000Z",
  addedAt: added,
};
const link: SpecContextItem = {
  id: "44444444-4444-4444-8444-444444444444",
  kind: "link",
  url: "https://example.com/alerts",
  label: "Alert guidelines",
  addedAt: added,
};

const steps = (
  intent: SpecSteps["intent"]["status"],
  requirements: SpecSteps["requirements"]["status"],
  design: SpecSteps["design"]["status"] = "empty",
  plan: SpecSteps["plan"]["status"] = "empty",
): SpecSteps => ({
  intent: { status: intent },
  requirements: { status: requirements },
  design: { status: design },
  plan: { status: plan },
});

const plan: NonNullable<Spec["plan"]> = {
  stages: [
    {
      name: "Foundations",
      tasks: [
        {
          id: "T1",
          title: "Contracts",
          lane: "Lane B",
          requirementIds: [],
          needs: [],
          details: "",
        },
        { id: "T2", title: "Port", lane: "Lane C", requirementIds: [], needs: [], details: "" },
      ],
    },
    {
      name: "Build",
      tasks: [
        {
          id: "T3",
          title: "Store",
          lane: "Lane A",
          requirementIds: [],
          needs: ["T1"],
          details: "",
        },
        {
          id: "T4",
          title: "Open run",
          lane: "Lane C",
          requirementIds: [],
          needs: ["T2"],
          details: "",
        },
      ],
    },
  ],
};

const spec: Spec = {
  id: "8f1d1d52-5a4c-4c35-9d9b-1b6f5b8f2a10",
  title: "Inbox and desktop alerts",
  intent: "Show me every run that needs me in one inbox.",
  requirements: [
    {
      id: "REQ-1.1",
      title: "List waiting runs",
      section: "Inbox",
      text: "When a run waits for the user, the app shall list it in the inbox.",
    },
  ],
  design: {
    summary: "A store in core keeps the list.",
    sections: [{ title: "Attention store", requirementIds: ["REQ-1.1"], body: "From run events." }],
  },
  plan: null,
  context: [],
  steps: {
    ...steps("approved", "approved", "draft"),
    intent: { status: "approved", approvedAt: "2026-12-04T10:00:00.000Z" },
  },
  revision: 5,
  createdAt: "2026-12-04T09:00:00.000Z",
  updatedAt: "2026-12-04T11:00:00.000Z",
};

/** The step a spec's page opens on while it is a draft: the first one out of date, else the last written. */
const lastWritten = (value: Spec): SpecStep =>
  SPEC_STEPS.find((step) => value.steps[step].outdated === true) ??
  SPEC_STEPS.findLast((step) => value.steps[step].status !== "empty") ??
  "intent";

/** One step's tab of a draft, with no assistant: `step` defaults to the one written last. */
const render = (
  value: Spec,
  step: SpecStep = lastWritten(value),
  place: TrajectoryPlace = trajectoryPlace(value.steps, "spec"),
) =>
  renderToStaticMarkup(
    <SpecView spec={value} step={step} place={place} busy={false} openLink={async () => false} />,
  );

describe("Single spec details", () => {
  const project = { projectId: "01900000-0000-4000-8000-000000000021", databaseEpoch: 7 };
  const client = () => ({ pluginCall: vi.fn(), workflow: vi.fn(), openWebLink: vi.fn() });
  const details = () => ({
    project,
    spec: { ...spec, context: [note] },
    place: trajectoryPlace(spec.steps, "spec"),
    api: specsApi(client()),
    onTab: vi.fn(),
  });

  it("shows only the selected panel without the page or list", () => {
    const props = details();
    const current = renderToStaticMarkup(renderSpecDetails(props));
    expect(current).toContain(`aria-labelledby="spec-tab-${props.place.stage}"`);
    expect(current).not.toContain("<main");
    expect(current).not.toContain("specs-list");
    const requirements = renderToStaticMarkup(
      renderSpecDetails({ ...props, choice: "requirements" }),
    );
    expect(requirements).toContain("When a run waits for the user");
    expect(requirements).not.toContain("Support call notes");
    const context = renderToStaticMarkup(renderSpecDetails({ ...props, choice: "context" }));
    expect(context).toContain("Support call notes");
    expect(context).not.toContain("When a run waits for the user");
  });

  it("targets the supplied project, epoch, spec and revision on a context change", async () => {
    const transport = client();
    transport.pluginCall.mockResolvedValue(spec);
    const view = renderSpecDetails({ ...details(), api: specsApi(transport), choice: "context" });
    const panel = elements(view).find((node) => node.type === SpecContextPanel);
    const controls = panel?.props.controls as SpecContextControls;
    await controls.remove(note.id);
    expect(transport.pluginCall).toHaveBeenCalledExactlyOnceWith("specs", "removeContext", {
      ...project,
      id: spec.id,
      revision: spec.revision,
      itemId: note.id,
    });
  });

  it("opens a Projects request on the full Specs page in the requested project", async () => {
    const runtime = createHookHarness();
    const transport = client();
    let focus: React.ComponentProps<typeof SpecsPage>["focus"];
    taskSpecs(transport, (project, specId, play) => {
      focus = { project, specId, play };
    }).open({ project: project.projectId, specId: spec.id });
    transport.pluginCall
      .mockResolvedValueOnce({ specs: [{ ...spec, projectId: project.projectId }] })
      .mockResolvedValueOnce(spec);
    const snapshot = {
      databaseEpoch: project.databaseEpoch,
      knownProjects: [
        { id: "active", instanceId: "active", path: "/code/active", loaded: { active: true } },
        { id: project.projectId, path: "/code/selected" },
      ],
    } as unknown as React.ComponentProps<typeof SpecsPage>["snapshot"];
    try {
      vi.spyOn(React, "useState").mockImplementation(
        runtime.hooks.useState as typeof React.useState,
      );
      vi.spyOn(React, "useEffect").mockImplementation(runtime.hooks.useEffect);
      vi.spyOn(React, "useRef").mockImplementation(runtime.hooks.useRef);
      const page = () =>
        runtime.render(() =>
          SpecsPage({
            api: specsApi(transport),
            active: true,
            focus,
            snapshot,
            onOpenProject: vi.fn(),
          }),
        );
      await expect
        .poll(() => elements(page()).find((node) => node.type === SpecView)?.props.spec)
        .toEqual(spec);
      expect(transport.pluginCall).toHaveBeenCalledWith("specs", "get", {
        ...project,
        id: spec.id,
      });
      const tree = elements(page());
      expect(tree.find((node) => node.type === "main")?.props["aria-label"]).toBe("Specs");
      expect(tree.some((node) => node.type === SpecList)).toBe(false);
    } finally {
      runtime.unmount();
      vi.restoreAllMocks();
    }
  });
});

describe("Specs model", () => {
  it("lays out letter lanes in letter order against stages", () => {
    const grid = planGrid(plan);
    expect(grid.lanes).toEqual(["Lane A", "Lane B", "Lane C"]);
    expect(grid.stages).toEqual(["Foundations", "Build"]);
    expect(grid.cells.map((lane) => lane.map((cell) => cell.map((task) => task.id)))).toEqual([
      [[], ["T3"]],
      [["T1"], []],
      [["T2"], ["T4"]],
    ]);
    // A plan saved before lanes were letters keeps its topic lanes, in order of first use.
    const topics = (lane: string) => ({ ...plan.stages[0]?.tasks[0], lane }) as never;
    const older = planGrid({
      stages: [{ name: "One", tasks: [topics("Platform"), topics("Lane A"), topics("Core")] }],
    });
    expect(older.lanes).toEqual(["Lane A", "Platform", "Core"]);
  });
});

describe("Spec view", () => {
  /** What a step's heading row offers, in order. */
  const offered = (html: string) =>
    [...html.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(([, label]) => label);

  it("shows one step on its tab: its heading, then what is written", () => {
    const html = render(spec);
    // Intent, requirements and design are written, so the spec is at the plan and Design is behind it.
    expect(html).toContain('<h2 id="spec-stage-design" class="sr-only">Design</h2>');
    expect(html).not.toContain("Finished.");
    expect(html).not.toContain("How the work will meet the requirements.");
    expect(html).toContain("A store in core keeps the list.");
    // Only the plan is left to write, which is the page's play button: nothing to generate here.
    expect(offered(html)).toEqual([]);
    expect(html).not.toContain(">Approve spec<");
    expect(html).toContain("<h3>Attention store</h3>");
    expect(html).not.toContain("Covers");
    // Only the step shown: no other step's content.
    expect(html).not.toContain("specs-intent");
    expect(html).not.toContain('<td class="specs-id">REQ-1.1</td>');
    expect(html).not.toContain("spec-section-actions");
    // A new spec's intent offers the rest of the spec in one turn.
    const fresh = render({ ...spec, steps: steps("draft", "empty") });
    expect(fresh).toContain('<h2 id="spec-stage-intent" class="sr-only">Intent</h2>');
    expect(offered(fresh)).toEqual(["Generate full spec"]);
    // A step ahead opens too. No text sits under a stage's heading.
    const here = render({ ...spec, steps: steps("draft", "empty") }, "requirements");
    expect(here).not.toContain("specs-table");
    const ahead = render({ ...spec, steps: steps("draft", "empty") }, "plan");
    expect(ahead).toContain('<h2 id="spec-stage-plan" class="sr-only">Plan</h2>');
    for (const gone of [
      "This spec is here.",
      "Not reached yet: this spec is at",
      "Approving the spec here",
    ])
      expect(fresh + here + ahead).not.toContain(gone);
    // No form steps, no Back or Next, no menus.
    for (const gone of ["cds--progress", ">Back<", ">Next<", ">Generate<", "More actions"])
      expect(html + fresh + here + ahead).not.toContain(gone);
    expect(html).not.toContain("\u2014");
  });

  it("only reads a step once the spec is in the Factory", () => {
    const building = render({ ...spec, steps: steps("draft", "empty") }, "intent", {
      stage: "factory-building",
      stalled: false,
      byHand: false,
    });
    expect(offered(building)).toEqual([]);
    expect(building).not.toContain("spec-section-actions");
    expect(building).toContain("specs-intent");
  });

  it("renders the intent and each requirement's text as Markdown", () => {
    const html = render({
      ...spec,
      steps: steps("draft", "empty"),
      intent:
        "## Problem\n\nA few **lifecycle** features are unused:\n\n- `session/close`\n- extra roots",
    });
    expect(html).toContain('<div class="specs-intent"><div class="chat-markdown"><h2>Problem</h2>');
    const intent = html.slice(html.indexOf('class="specs-intent"'), html.indexOf("</section>"));
    expect(intent).toContain("<h2>Problem</h2>");
    expect(intent).toContain("<strong>lifecycle</strong>");
    expect(intent).toContain("<li><code>session/close</code></li>");
    expect(intent).not.toContain("##");
    expect(intent).not.toContain("**");
    // Requirement text is Markdown too.
    expect(render({ ...spec, steps: steps("approved", "draft") })).toMatch(
      /class="specs-requirement-text"><div class="chat-markdown"><p>/,
    );
  });

  it("leaves approval to play once all four steps are written, and marks an outdated step", () => {
    const whole = { ...spec, steps: steps("draft", "draft", "draft", "draft"), plan };
    const written = render(whole);
    // The plan is where the spec waits for approval; nothing is left to generate.
    expect(written).toContain('<h2 id="spec-stage-plan" class="sr-only">Plan</h2>');
    expect(written).not.toContain("Approve spec");
    expect(written).not.toContain("Generate");
    const html = render({
      ...spec,
      steps: {
        ...steps("approved", "draft", "draft", "draft"),
        design: { status: "draft", outdated: true },
      },
      plan,
    });
    // The spec is back on the outdated design, which says so; play writes it again.
    expect(html).toContain('<h2 id="spec-stage-design" class="sr-only">Design</h2>');
    expect(html).toContain('role="status"');
    expect(html).toContain("An earlier step changed since the design was written.");
    expect(offered(html)).toEqual([]);
  });

  it("says why an approved plan cannot run, under the plan", () => {
    const at = "2026-12-04T10:00:00.000Z";
    const clash = {
      stages: [
        {
          name: "Build",
          tasks: [
            { id: "T1", title: "One", lane: "Lane A", requirementIds: [], needs: [], details: "" },
            { id: "T2", title: "Two", lane: "Lane A", requirementIds: [], needs: [], details: "" },
          ],
        },
      ],
    };
    const html = render({
      ...spec,
      plan: clash,
      steps: {
        intent: { status: "approved", approvedAt: at },
        requirements: { status: "approved", approvedAt: at },
        design: { status: "approved", approvedAt: at },
        plan: { status: "approved", approvedAt: at },
      },
    });
    const plan = html.slice(html.indexOf('id="spec-stage-plan"'));
    expect(plan).toContain("T1 and T2 are both in Lane A");
    // An approved plan offers nothing more.
    expect(offered(html)).toEqual([]);
  });

  it("lists requirements with no visible header row", () => {
    const html = render({ ...spec, steps: steps("approved", "draft") });
    // The column names stay for screen readers only.
    expect(html).toContain('<thead class="sr-only"><tr><th scope="col">ID</th>');
    expect(html).toContain('<td class="specs-id">REQ-1.1</td>');
    expect(html).toMatch(/<td class="specs-section">[^<]+<\/td>/);
  });

  it("shows the plan as stages against lanes", () => {
    const html = render({
      ...spec,
      plan,
      steps: steps("approved", "approved", "approved", "draft"),
    });
    expect(html).toContain('<thead class="sr-only">');
    expect(html).not.toContain("Stage 1");
    // A stage heading is only its name: no task count.
    expect(html).not.toContain("2 at once");
    expect(html).not.toContain("specs-plan-dots");
    // Stages run down the side, in order. Lanes are the columns, named only for screen readers.
    const cells = (pattern: RegExp) =>
      [...html.matchAll(pattern)].map((m) => m[1]?.replace(/<!-- -->/g, ""));
    expect(cells(/<th scope="row"[^>]*><span[^>]*>(.+?)<\/span>/g)).toEqual([
      "1. Foundations",
      "2. Build",
    ]);
    expect(cells(/<th scope="col" class="specs-plan-lane">([^<]+)</g)).toEqual([
      "Lane A",
      "Lane B",
      "Lane C",
    ]);
    // A card is only its id and title: no dependency line.
    expect(html).not.toContain("Needs T");
    expect(html).not.toContain("Can start at once");
  });
});

describe("Running a spec's plan", () => {
  const workflowId = "33333333-3333-4333-8333-333333333333";
  /** A workflow record with the plan's tasks and the given states, in plan order. */
  const record = (status: string | undefined, states: string[] = []) =>
    ({
      id: workflowId,
      definition: {
        tasks: [...["T1", "T2", "T3", "T4"].map((id) => ({ id, name: id })), { name: "No id" }],
      },
      ...(status
        ? { snapshot: { status, tasks: states.map((state, index) => ({ index, state })) } }
        : {}),
    }) as unknown as WorkflowRecord;

  it("reads each plan task's state from the workflow by task id", () => {
    const view = planRunView(record("running", ["accepted", "verifying", "pending"]));
    expect(view.status).toBe("Running");
    expect(view.ended).toBe(false);
    expect([...view.tasks].map(([id, task]) => `${id}:${task.label}`)).toEqual([
      "T1:Accepted",
      "T2:Verifying",
      "T3:Waiting",
      "T4:Waiting",
    ]);
    expect(planRunView(record(undefined))).toMatchObject({ status: "Starting", ended: false });
    for (const status of ["completed", "failed", "cancelled"])
      expect(planRunView(record(status)).ended).toBe(true);
  });

  it("puts each task's state on its card", () => {
    const html = renderToStaticMarkup(
      <PlanGrid plan={plan} tasks={planRunView(record("running", ["accepted", "failed"])).tasks} />,
    );
    expect(html.match(/data-state="(\w+)"/g)).toEqual([
      'data-state="accepted"',
      'data-state="failed"',
      'data-state="pending"',
      'data-state="pending"',
    ]);
    expect(html).toContain('<span class="specs-plan-task-state">Accepted</span>');
    expect(renderToStaticMarkup(<PlanGrid plan={plan} />)).not.toContain("specs-plan-task-state");
  });

  it("reads the workflow again while it works and stops when it ends, fails or is left", async () => {
    const waits: Array<{ run: () => void; delay: number }> = [];
    const cleared: unknown[] = [];
    const timers = {
      setTimeout: ((run: () => void, delay: number) => waits.push({ run, delay })) as never,
      clearTimeout: ((timer: unknown) => cleared.push(timer)) as never,
    };
    const answers = [record("running"), record("completed")];
    const seen: string[] = [];
    const report = (run: PlanRunState) =>
      seen.push(
        run.state === "ready"
          ? run.value.status
          : `${run.state}:${"error" in run ? run.error : ""}`,
      );
    followPlanRun(async () => ({ record: answers.shift() as WorkflowRecord }), report, timers);
    await expect.poll(() => seen).toEqual(["Running"]);
    expect(waits.map((wait) => wait.delay)).toEqual([PLAN_RUN_POLL_MS]);
    waits[0]?.run();
    await expect.poll(() => seen).toEqual(["Running", "Completed"]);
    expect(waits).toHaveLength(1);

    seen.length = 0;
    followPlanRun(
      () => Promise.reject(new Error("This workflow no longer exists")),
      report,
      timers,
    );
    followPlanRun(() => Promise.reject("no"), report, timers);
    await expect
      .poll(() => seen)
      .toEqual(["failed:This workflow no longer exists", "failed:It may have been deleted."]);
    expect(waits).toHaveLength(1);

    // Leaving the page drops an answer that is still on its way.
    seen.length = 0;
    let answer: (value: { record: WorkflowRecord }) => void = () => undefined;
    const stop = followPlanRun(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
      report,
      timers,
    );
    stop();
    answer({ record: record("running") });
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([]);
    expect(cleared).toHaveLength(1);
  });
});

describe("Specs coverage", () => {
  const requirement = (id: string, extra: Partial<Spec["requirements"][number]> = {}) => ({
    id,
    title: `Title ${id}`,
    section: "Inbox",
    text: `The app shall do ${id}.`,
    ...extra,
  });
  const covered: Spec = {
    ...spec,
    requirements: [
      requirement("REQ-1"),
      requirement("REQ-2", { dependsOn: ["REQ-1"] }),
      requirement("REQ-3", { dependsOn: ["REQ-4"] }),
      requirement("REQ-4", { state: "draft" }),
      requirement("REQ-5", { state: "retired" }),
    ],
    design: {
      summary: "A store.",
      sections: [{ title: "Store", requirementIds: ["REQ-1", "REQ-5"], body: "" }],
    },
    plan,
    steps: steps("approved", "approved", "approved", "draft"),
  };

  it("warns about active requirements a step leaves out and retired ones it names", () => {
    expect(coverageWarnings(covered, "design")).toEqual([
      "No design section covers REQ-2 and REQ-3.",
      "The design still names REQ-5, which is retired.",
    ]);
    // The plan's tasks name no requirement; open questions and retired requirements do not count.
    expect(coverageWarnings(covered, "plan")).toEqual([
      "No plan task delivers REQ-1, REQ-2 and REQ-3.",
    ]);
    // Open questions are flagged on the requirements step so they are not approved unnoticed.
    expect(coverageWarnings(covered, "requirements")).toEqual(["Open question: REQ-4"]);
    expect(
      coverageWarnings(
        {
          ...covered,
          requirements: [requirement("REQ-1", { state: "draft" }), ...covered.requirements],
        },
        "requirements",
      ),
    ).toEqual(["Open questions: REQ-1 and REQ-4"]);
    expect(
      coverageWarnings({ ...covered, requirements: [requirement("REQ-1")] }, "intent"),
    ).toEqual([]);
    expect(
      coverageWarnings({ ...covered, requirements: [requirement("REQ-1")] }, "requirements"),
    ).toEqual([]);
    // A step with no content has nothing to warn about.
    expect(coverageWarnings({ ...covered, plan: null }, "plan")).toEqual([]);
    const two = { title: "Old", requirementIds: ["REQ-4", "REQ-5"], body: "" };
    expect(
      coverageWarnings(
        {
          ...covered,
          requirements: covered.requirements.map((each) => ({ ...each, state: "retired" })),
          design: { summary: "A store.", sections: [two] },
        },
        "design",
      ),
    ).toEqual(["The design still names REQ-4 and REQ-5, which are retired."]);
  });

  it("gives each requirement its state and where it is not covered", () => {
    expect(
      requirementRows(covered).map((row) => [row.requirement.id, row.stateLabel, row.gaps]),
    ).toEqual([
      ["REQ-1", undefined, ["Not in plan"]],
      ["REQ-2", undefined, ["Not in design", "Not in plan"]],
      ["REQ-3", undefined, ["Not in design", "Not in plan"]],
      ["REQ-4", "Open question", []],
      ["REQ-5", "Retired", []],
    ]);
    // A dependency on an open question says so.
    expect(requirementRows(covered).map((row) => row.dependsOn)).toEqual([
      [],
      ["REQ-1"],
      ["REQ-4 (open question)"],
      [],
      [],
    ]);
    // Before the design and plan are written there is nothing to be missing from.
    expect(
      requirementRows({ ...covered, design: null, plan: null }).flatMap((row) => row.gaps),
    ).toEqual([]);
  });

  it("shows states, dependencies and gaps in the requirements table", () => {
    const html = render({ ...covered, steps: steps("draft", "draft") });
    expect(html).toContain("Open question");
    expect(html).toContain('<tr class="specs-requirement--retired">');
    expect(html).toContain("Depends on REQ-1");
    expect(html).toContain("Depends on REQ-4 (open question)");
    expect(html).toMatch(/class="specs-requirement-gap">.*Not in design\. Not in plan\.<\/span>/);
    // The requirements step warns about its open questions.
    expect(html).toContain("Open question: REQ-4");
  });

  it("shows the warnings above a design, whether or not the spec is fully written", () => {
    const html = render({ ...covered, steps: steps("draft", "draft", "draft") });
    expect(html).toContain("No design section covers REQ-2 and REQ-3.");
    expect(html).toContain("The design still names REQ-5, which is retired.");
    expect(html).toContain('role="status"');
    // They stay on the design's tab once the plan is written; approval is the page's play button.
    const whole = render(
      { ...covered, steps: steps("draft", "draft", "draft", "draft") },
      "design",
    );
    expect(whole).toContain('role="status"');
    expect(whole).toContain("No design section covers REQ-2 and REQ-3.");
    // A design that covers every active requirement has no warning.
    expect(render(spec)).not.toContain("specs-coverage");
  });
});

describe("Spec list", () => {
  it("lists every spec with its project, state and when it changed, and opens one", () => {
    const opened: string[] = [];
    const html = renderToStaticMarkup(
      <SpecList
        rows={[
          {
            id: spec.id,
            title: spec.title,
            project: "app",
            state: "Design needs approval",
            updatedAt: spec.updatedAt,
          },
        ]}
        onOpen={(id) => opened.push(id)}
      />,
    );
    for (const header of ["Title", "Project", "State", "Updated"])
      expect(html).toContain(`>${header}<`);
    expect(html).toContain('class="specs-list-open">Inbox and desktop alerts</button>');
    expect(html).toContain(">Design needs approval<");
    expect(html).not.toContain("New");
  });

  it("says only that there are no specs", () => {
    expect(renderToStaticMarkup(<SpecList rows={[]} onOpen={() => undefined} />)).toBe(
      '<p class="empty" role="status">No specs.</p>',
    );
  });
});

describe("Spec context", () => {
  const controls = {
    add: async () => undefined,
    update: async () => undefined,
    refresh: async () => undefined,
    remove: async () => undefined,
  };
  const panel = (context: SpecContextItem[]) =>
    renderToStaticMarkup(
      <SpecContextPanel
        context={context}
        controls={controls}
        openLink={async () => false}
        active
      />,
    );

  it("sizes notes and files in characters and links not at all", () => {
    expect(contextSize(note)).toBe("48 characters");
    expect(contextSize(file)).toBe("1,234 characters");
    expect(contextSize({ ...note, text: "x" })).toBe("1 character");
    expect(contextSize(link)).toBeUndefined();
    expect(noteCount("x".repeat(1500))).toBe("1,500 / 20,000 characters");
  });

  it("names each row and gives it its kind's actions", () => {
    expect(
      contextRows([note, file, link, { ...link, label: undefined }]).map(
        ({ name, size, copiedAt, actions }) => ({ name, size, copiedAt, actions }),
      ),
    ).toEqual([
      {
        name: "Support call notes",
        size: "48 characters",
        copiedAt: undefined,
        actions: ["edit", "remove"],
      },
      {
        name: "docs/alerts.md",
        size: "1,234 characters",
        copiedAt: "2026-12-04T09:45:00.000Z",
        actions: ["refresh", "remove"],
      },
      {
        name: "Alert guidelines",
        size: undefined,
        copiedAt: undefined,
        actions: ["edit", "open", "remove"],
      },
      {
        name: "https://example.com/alerts",
        size: undefined,
        copiedAt: undefined,
        actions: ["edit", "open", "remove"],
      },
    ]);
  });

  it("saves new items, only the changed fields of an edit, and nothing while incomplete", () => {
    expect(contextSave(newContextDraft("note"))).toBeUndefined();
    expect(contextSave({ kind: "note", title: " Notes ", text: "Body" })).toEqual({
      action: "add",
      item: { kind: "note", title: "Notes", text: "Body" },
    });
    expect(contextSave({ kind: "file", path: " docs/a.md " })).toEqual({
      action: "add",
      item: { kind: "file", path: "docs/a.md" },
    });
    expect(contextSave(newContextDraft("file"))).toBeUndefined();
    expect(contextSave({ kind: "link", url: "https://a.example", label: "" })).toEqual({
      action: "add",
      item: { kind: "link", url: "https://a.example" },
    });
    expect(contextSave({ kind: "link", url: "https://a.example", label: "A" })).toEqual({
      action: "add",
      item: { kind: "link", url: "https://a.example", label: "A" },
    });
    expect(contextSave(newContextDraft("link"))).toBeUndefined();

    const noteDraft = editContextDraft(note);
    expect(noteDraft).toEqual({
      kind: "note",
      itemId: note.id,
      title: note.title,
      text: note.text,
    });
    if (noteDraft?.kind !== "note") throw new Error("Expected a note draft");
    expect(contextSave(noteDraft, note)).toBeUndefined();
    expect(contextSave({ ...noteDraft, text: "New" }, note)).toEqual({
      action: "update",
      itemId: note.id,
      changes: { kind: "note", text: "New" },
    });
    expect(contextSave({ ...noteDraft, title: "Renamed" }, note)).toEqual({
      action: "update",
      itemId: note.id,
      changes: { kind: "note", title: "Renamed" },
    });

    const linkDraft = editContextDraft(link);
    if (linkDraft?.kind !== "link") throw new Error("Expected a link draft");
    expect(contextSave(linkDraft, link)).toBeUndefined();
    // Clearing the label removes it.
    expect(contextSave({ ...linkDraft, label: "" }, link)).toEqual({
      action: "update",
      itemId: link.id,
      changes: { kind: "link", label: null },
    });
    expect(contextSave({ ...linkDraft, url: "https://b.example" }, link)).toEqual({
      action: "update",
      itemId: link.id,
      changes: { kind: "link", url: "https://b.example" },
    });
    expect(editContextDraft(file)).toBeUndefined();
  });

  it("keeps context off the steps' tabs, and shows the empty state on its own", () => {
    // Context has its own tab on the page: a step shows no control for it.
    expect(render(spec)).not.toContain("Context");
    expect(render({ ...spec, context: [note, file, link] })).not.toContain("Context");
    expect(panel([])).toContain("No context yet.");
    expect(panel([])).toContain("Add");
  });

  it("lists a row of each kind with its icon, name, size and copy time, and a menu", () => {
    const html = panel([note, file, link]);
    expect(html).not.toContain("No context yet.");
    expect(html.match(/class="specs-context-row"/g)).toHaveLength(3);
    for (const name of [
      "Note: </span>Support call notes",
      "File: </span>docs/alerts.md",
      "Link: </span>Alert guidelines",
    ])
      expect(html).toContain(name);
    expect(html).toContain("48 characters");
    expect(html).toContain("1,234 characters, Copied ");
    for (const name of ["Support call notes", "docs/alerts.md", "Alert guidelines"])
      expect(html).toContain(`aria-label="Actions for ${name}"`);
  });

  it("sends each change with the spec's identity and revision", async () => {
    const calls: unknown[] = [];
    const record = (name: string) => async (request: unknown) => {
      calls.push([name, request]);
      return spec;
    };
    const base = { projectPath: "/repo", id: spec.id, revision: 5 } as never;
    const sent = specContextControls(
      {
        addContext: record("add"),
        updateContext: record("update"),
        refreshContext: record("refresh"),
        removeContext: record("remove"),
      },
      base,
    );
    await sent.add({ kind: "link", url: "https://a.example" });
    await sent.update(note.id, { kind: "note", text: "New" });
    await sent.refresh(file.id);
    await sent.remove(link.id);
    expect(calls).toEqual([
      ["add", { ...(base as object), item: { kind: "link", url: "https://a.example" } }],
      ["update", { ...(base as object), itemId: note.id, changes: { kind: "note", text: "New" } }],
      ["refresh", { ...(base as object), itemId: file.id }],
      ["remove", { ...(base as object), itemId: link.id }],
    ]);
  });
});

describe("pagePlay", () => {
  const can = { assistant: "ready" as const, queue: true, pull: true, resume: true };
  const write: AdvanceOffer = {
    action: { kind: "write", step: "design" },
    label: "Write design",
  };

  it("passes the spec's next step through when the page can take it", () => {
    expect(pagePlay(write, can)).toBe(write);
    // With no chat yet, play starts one.
    expect(pagePlay(write, { ...can, assistant: "none" })).toBe(write);
    for (const offer of [
      { action: { kind: "approve" as const }, label: "Approve spec" },
      { action: { kind: "queue" as const }, label: "Add to Factory queue" },
      { action: { kind: "pull" as const }, label: "Pull now" },
      { action: { kind: "continue" as const }, label: "Continue" },
      { label: "The Factory is building it" },
    ])
      expect(pagePlay(offer, can)).toBe(offer);
  });

  it("says why it cannot write: the project is closed, or the assistant is at work", () => {
    expect(pagePlay(write, { ...can, assistant: undefined })).toEqual({
      label: "Project closed: open it to write this step",
    });
    expect(pagePlay(write, { ...can, assistant: "busy" })).toEqual({
      label: "The Work Owner is writing",
    });
    // Approving needs no assistant.
    const approve: AdvanceOffer = { action: { kind: "approve" }, label: "Approve spec" };
    expect(pagePlay(approve, { ...can, assistant: undefined })).toBe(approve);
  });

  it("points to the Factory page for a step this page was not given", () => {
    const none = { assistant: "ready" as const, queue: false, pull: false, resume: false };
    expect(pagePlay({ action: { kind: "queue" }, label: "Add to Factory queue" }, none)).toEqual({
      label: "Add to Factory queue from the Factory page",
    });
    expect(pagePlay({ action: { kind: "pull" }, label: "Pull now" }, none)).toEqual({
      label: "Pull now from the Factory page",
    });
    expect(pagePlay({ action: { kind: "continue" }, label: "Continue" }, none)).toEqual({
      label: "Continue from the Factory page",
    });
  });
});
