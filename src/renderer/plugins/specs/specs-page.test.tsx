import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Spec, SpecSteps, WorkflowRecord } from "../../../bridge/index.js";
import {
  coverageWarnings,
  followPlanRun,
  movedStep,
  openingStep,
  PLAN_RUN_POLL_MS,
  type PlanRunState,
  planGrid,
  planRunView,
  requirementRows,
  stepNote,
  trackerSteps,
} from "./specs-model.js";
import { PlanGrid, PlanRun, SpecView } from "./specs-page.js";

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

const render = (value: Spec) =>
  renderToStaticMarkup(
    <SpecView spec={value} busy={false} openLink={async () => false} onApprove={() => undefined} />,
  );

describe("Specs model", () => {
  it("fills approved steps, half fills the current one and leaves later ones empty", () => {
    expect(trackerSteps(steps("approved", "draft")).map((step) => step.state)).toEqual([
      "approved",
      "current",
      "later",
      "later",
    ]);
    expect(openingStep(steps("approved", "draft"))).toBe("requirements");
    expect(openingStep(steps("approved", "approved", "approved", "approved"))).toBe("plan");
  });

  it("offers Approve only for a draft whose earlier steps are approved", () => {
    expect(stepNote(steps("approved", "draft"), "requirements")).toEqual({ kind: "approve" });
    expect(stepNote(steps("draft", "draft"), "requirements")).toEqual({
      kind: "text",
      text: "Approve the earlier steps first.",
    });
    expect(stepNote(steps("draft", "empty"), "requirements")).toEqual({
      kind: "text",
      text: "Approve the earlier steps first.",
    });
  });

  it("offers Write for the next step once the step before it is approved", () => {
    expect(stepNote(steps("approved", "empty"), "requirements")).toEqual({ kind: "write" });
  });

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

  it("marks steps an earlier change left out of date", () => {
    const value = {
      ...steps("approved", "draft", "draft"),
      design: { status: "draft", outdated: true },
    } as const;
    expect(trackerSteps(value).map((step) => step.outdated)).toEqual([false, false, true, false]);
  });

  it("moves between steps with arrow, Home and End keys", () => {
    expect(movedStep("intent", "ArrowLeft")).toBe("plan");
    expect(movedStep("plan", "ArrowRight")).toBe("intent");
    expect(movedStep("design", "Home")).toBe("intent");
    expect(movedStep("intent", "End")).toBe("plan");
    expect(movedStep("intent", "Enter")).toBeUndefined();
  });
});

describe("Spec view", () => {
  it("puts a warning on each tab an earlier change left out of date", () => {
    const html = render({
      ...spec,
      steps: {
        ...spec.steps,
        design: { status: "draft", outdated: true },
        plan: { status: "draft", outdated: true },
      },
    });
    expect(html.match(/specs-tab-warning/g)).toHaveLength(2);
    const design = html.slice(
      html.indexOf('id="specs-tab-design"'),
      html.indexOf('id="specs-tab-plan"'),
    );
    expect(design).toContain("specs-tab-warning");
    expect(design).toContain("An earlier step changed after this one was written.");
  });

  it("opens on the step that needs review, with Approve and its design", () => {
    const html = render(spec);
    // The spec picker names the spec; the view repeats no title.
    expect(html).not.toContain("Inbox and desktop alerts");
    expect(html).not.toContain("steps approved");
    // The tab names the step; the panel repeats no heading.
    expect(html).not.toContain("<h3");
    expect(html).not.toContain("specs-tab-warning");
    expect(
      [...html.matchAll(/role="tab"[^>]*aria-selected="(true|false)"/g)].map((m) => m[1]),
    ).toEqual(["false", "false", "true", "false"]);
    expect(html).toContain("specs-tab specs-tab--approved");
    expect(html).toContain("specs-tab specs-tab--current");
    expect(html).toContain(">Approve<");
    expect(html).toContain("<h4>Attention store</h4>");
    expect(html).toContain("Covers REQ-1.1");
    expect(html).not.toContain("—");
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

  it("puts each written step's menu in its own tab", () => {
    const view = (value: Spec) =>
      renderToStaticMarkup(
        <SpecView
          spec={value}
          busy={false}
          openLink={async () => false}
          onApprove={() => undefined}
          request={{ status: "ready", send: () => undefined }}
        />,
      );
    const menus = (html: string) =>
      [...html.matchAll(/aria-label="More actions for (\w+)"/g)].map((match) => match[1]);
    const done = view({
      ...spec,
      plan,
      steps: steps("approved", "approved", "approved", "approved"),
    });
    expect(menus(done)).toEqual(["intent", "requirements", "design", "plan"]);
    // Each menu follows its own tab, inside that step's cell.
    expect(done.indexOf("More actions for plan")).toBeGreaterThan(
      done.indexOf('id="specs-tab-plan"'),
    );
    expect(done).not.toContain("specs-panel-menu");
    expect(done).not.toContain("specs-plan-menu");
    // Steps the chat has not written have no menu.
    expect(menus(view({ ...spec, steps: steps("approved", "draft") }))).toEqual([
      "intent",
      "requirements",
    ]);
  });
});

describe("Running a spec's plan", () => {
  const at = "2026-12-04T10:00:00.000Z";
  const approved: Spec = {
    ...spec,
    plan,
    steps: {
      intent: { status: "approved", approvedAt: at },
      requirements: { status: "approved", approvedAt: at },
      design: { status: "approved", approvedAt: at },
      plan: { status: "approved", approvedAt: at },
    },
  };
  const workflowId = "33333333-3333-4333-8333-333333333333";
  const linked: Spec = { ...approved, run: { workflowId, revision: 5, startedAt: at } };
  const controls = {
    open: () => undefined,
    read: async () => ({}) as never,
    start: () => undefined,
  };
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
  const line = (value: Spec, view?: PlanRunState, busy = false) =>
    renderToStaticMarkup(<PlanRun spec={value} busy={busy} run={controls} view={view} />);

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

  it("offers Run plan once every step is approved, and says why it cannot run", () => {
    const view = (value: Spec) =>
      renderToStaticMarkup(
        <SpecView
          spec={value}
          busy={false}
          openLink={async () => false}
          onApprove={() => undefined}
          run={controls}
        />,
      );
    expect(view(approved)).toContain("Run plan</button>");
    // A draft plan shows Approve, not Run plan.
    expect(
      view({ ...approved, steps: { ...approved.steps, plan: { status: "draft" } } }),
    ).not.toContain("Run plan");
    // Without a Workflows page behind it, the spec has no way to run.
    expect(render(approved)).not.toContain("Run plan");

    expect(line(approved)).not.toContain("disabled");
    expect(line(approved, undefined, true)).toContain("disabled");
    const clash = structuredClone(approved);
    for (const task of clash.plan?.stages[0]?.tasks ?? []) task.lane = "Lane A";
    const blocked = line(clash);
    expect(blocked).toContain("disabled");
    expect(blocked).toContain("Lane A");
  });

  it("shows how the saved workflow stands and when the plan can run again", () => {
    const running = line(linked, { state: "ready", value: planRunView(record("running")) });
    expect(running).toContain("Workflow: Running.");
    expect(running).toContain("Open workflow");
    expect(running).not.toContain("Run plan again");
    expect(running).not.toContain("The spec changed");

    expect(line(linked, { state: "loading" })).toContain("Reading the workflow");
    expect(line(linked, { state: "loading" })).not.toContain("Run plan again");
    const failed = line(linked, { state: "ready", value: planRunView(record("failed")) });
    expect(failed).toContain("Workflow: Failed.");
    expect(failed).toContain("Run plan again");
    const gone = line(linked, { state: "failed", error: "This workflow no longer exists" });
    expect(gone).toContain("Could not read the workflow. This workflow no longer exists");
    expect(gone).toContain("Run plan again");

    expect(
      line({ ...linked, revision: 6 }, { state: "ready", value: planRunView(record("running")) }),
    ).toContain("The spec changed after this workflow started");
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
    expect(coverageWarnings(covered, "requirements")).toEqual([
      "REQ-4 is still an open question. Answer it in the chat before you approve.",
    ]);
    expect(
      coverageWarnings(
        {
          ...covered,
          requirements: [requirement("REQ-1", { state: "draft" }), ...covered.requirements],
        },
        "requirements",
      ),
    ).toEqual([
      "REQ-1 and REQ-4 are still open questions. Answer them in the chat before you approve.",
    ]);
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
    const html = render({ ...covered, steps: steps("approved", "draft", "draft", "draft") });
    expect(html).toContain("Open question");
    expect(html).toContain('<tr class="specs-requirement--retired">');
    expect(html).toContain("Depends on REQ-1");
    expect(html).toContain("Depends on REQ-4 (open question)");
    expect(html).toMatch(/class="specs-requirement-gap">.*Not in design\. Not in plan\.<\/span>/);
    // The requirements step warns about its open questions, and still offers Approve.
    expect(html).toContain("REQ-4 is still an open question.");
    expect(html).toContain("Approve");
  });

  it("shows the warnings above a design and keeps Approve", () => {
    const html = render({ ...covered, steps: steps("approved", "approved", "draft", "draft") });
    expect(html).toContain("No design section covers REQ-2 and REQ-3.");
    expect(html).toContain("The design still names REQ-5, which is retired.");
    expect(html).toContain('role="status"');
    expect(html).toContain("Approve");
    // A design that covers every active requirement has no warning.
    expect(render(spec)).not.toContain("specs-coverage");
  });
});
