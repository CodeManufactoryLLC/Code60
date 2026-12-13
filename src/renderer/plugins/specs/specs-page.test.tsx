import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Spec, SpecSteps, SpecTask, WorkflowRecord } from "../../../bridge/index.js";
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
import {
  PlanGrid,
  PlanRun,
  planStatusNote,
  type SpecTaskControls,
  SpecView,
} from "./specs-page.js";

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

  const task = (status: SpecTask["status"], factoryOn = true): SpecTask => ({
    id: "44444444-4444-4444-8444-444444444444",
    specId: approved.id,
    status,
    revision: 3,
    factoryOn,
  });
  /** The Plan tab's controls for the spec's task, recording what each button asks for. */
  const work = (entry: SpecTask | undefined) => {
    const calls: string[] = [];
    return {
      calls,
      controls: {
        task: entry,
        queue: (target: SpecTask) => calls.push(`queue ${target.status}`),
        back: (target: SpecTask) => calls.push(`back ${target.status}`),
        openFactory: () => calls.push("factory"),
      },
    };
  };
  const withWork = (
    value: Spec,
    controls: Partial<SpecTaskControls> | undefined,
    options: { view?: PlanRunState; busy?: boolean; run?: typeof controls | false } = {},
  ) =>
    renderToStaticMarkup(
      <PlanRun
        spec={value}
        busy={options.busy ?? false}
        run={options.run === false ? undefined : runControls}
        view={options.view}
        work={controls as SpecTaskControls | undefined}
      />,
    );
  const runControls = { ...controls };
  type Button = ReactElement<{ children?: ReactNode; onClick?(): void; disabled?: boolean }>;
  /** The buttons of PlanRun, which has no hooks, by their text. */
  const buttons = (props: Parameters<typeof PlanRun>[0]) => {
    const tree = PlanRun(props) as Button;
    const all: Button[] = [];
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === "object" && "props" in node) {
        const element = node as Button;
        if (typeof element.props.children === "string" && "onClick" in element.props)
          all.push(element);
        walk(element.props.children);
      }
    };
    walk(tree);
    return new Map(all.map((button) => [button.props.children as string, button]));
  };

  it("offers Add To Factory Queue and Run Manually once every step is approved", () => {
    const view = (value: Spec, controls?: SpecTaskControls) =>
      renderToStaticMarkup(
        <SpecView
          spec={value}
          busy={false}
          openLink={async () => false}
          onApprove={() => undefined}
          run={runControls}
          work={controls}
        />,
      );
    const ready = work(task("ready")).controls;
    const html = view(approved, ready);
    expect(html).toContain(">Add To Factory Queue</button>");
    expect(html).toContain(">Run Manually</button>");
    expect(html.indexOf("Add To Factory Queue")).toBeLessThan(html.indexOf("Run Manually"));
    expect(html).not.toContain("Run plan");
    // A draft plan shows Approve, not the two choices.
    const draft = { ...approved, steps: { ...approved.steps, plan: { status: "draft" as const } } };
    expect(view(draft, ready)).not.toContain("Add To Factory Queue");
    expect(view(draft, ready)).not.toContain("Run Manually");
    // Without a Workflows page or a task behind it, the spec has no way to run.
    expect(render(approved)).not.toContain("Run Manually");
    expect(render(approved)).not.toContain("Add To Factory Queue");
    // With the task alone the Plan tab still says where it stands.
    const queuedOnly = renderToStaticMarkup(
      <SpecView
        spec={approved}
        busy={false}
        openLink={async () => false}
        onApprove={() => undefined}
        work={work(task("factory-queued")).controls}
      />,
    );
    expect(queuedOnly).toContain("Queued.");
    expect(queuedOnly).not.toContain("Run Manually");
  });

  it("says what each choice does, and why it cannot run", () => {
    const ready = work(task("ready")).controls;
    const html = withWork(approved, ready);
    expect(html).toContain("Every step is approved.");
    expect(html).toContain("Add To Factory Queue lets this project&#x27;s Factory build it");
    expect(html).toContain("Run Manually opens a workflow");
    expect(html).not.toContain("disabled");
    expect(withWork(approved, ready, { busy: true }).match(/disabled=""/g)?.length).toBe(2);
    const clash = structuredClone(approved);
    for (const entry of clash.plan?.stages[0]?.tasks ?? []) entry.lane = "Lane A";
    const blocked = withWork(clash, ready);
    expect(blocked.match(/disabled=""/g)?.length).toBe(2);
    expect(blocked).toContain("Lane A");
    // Without the Factory plugin, Add To Factory Queue stays, disabled, and says how to turn it on.
    const { queue: _queue, ...noFactory } = ready;
    const off = withWork(approved, noFactory);
    expect(off).toContain("Turn on the Factory plugin in Settings → Plugins");
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*>Add To Factory Queue/);
    expect(off).not.toContain("Open Factory");
    // Until the task is read, it cannot be queued but can still run.
    const unread = withWork(approved, { ...ready, task: undefined });
    expect(unread).toMatch(/<button[^>]*disabled=""[^>]*>Add To Factory Queue/);
    expect(unread).toMatch(/<button(?![^>]*disabled)[^>]*>Run Manually/);
  });

  it("points to the Factory page when this project's Factory is off", () => {
    const { calls, controls } = work(task("ready", false));
    const html = withWork(approved, controls);
    expect(html).toContain("This project&#x27;s Factory is off, so a queued spec waits");
    expect(html).toContain(">Open Factory</button>");
    const props = {
      spec: approved,
      busy: false,
      run: runControls,
      view: undefined,
      work: controls,
    };
    buttons(props).get("Open Factory")?.props.onClick?.();
    buttons(props).get("Add To Factory Queue")?.props.onClick?.();
    expect(calls).toEqual(["factory", "queue ready"]);
    expect(withWork(approved, work(task("ready")).controls)).not.toContain("Open Factory");
  });

  it("runs Run Manually through the workflow wizard", () => {
    let started = 0;
    const run = { ...runControls, start: () => started++ };
    const props = {
      spec: approved,
      busy: false,
      run,
      view: undefined,
      work: work(task("ready")).controls,
    };
    buttons(props).get("Run Manually")?.props.onClick?.();
    expect(started).toBe(1);
  });

  it("shows where a queued, building or finished spec stands, with Back to Ready", () => {
    const queued = work(task("factory-queued"));
    const html = withWork(approved, queued.controls);
    expect(html).toContain("Queued. The Factory builds the first task in its queue");
    expect(html).not.toContain("Add To Factory Queue");
    // A queued task is not run by hand; it goes back to Ready first.
    expect(html).not.toContain("Run Manually");
    expect(html).toContain(">Back to Ready</button>");
    buttons({
      spec: approved,
      busy: false,
      run: runControls,
      view: undefined,
      work: queued.controls,
    })
      .get("Back to Ready")
      ?.props.onClick?.();
    expect(queued.calls).toEqual(["back factory-queued"]);
    const waiting = withWork(approved, work(task("factory-queued", false)).controls);
    expect(waiting).toContain("Queued. This project&#x27;s Factory is off");
    // Once queued, Open Factory stays, whether or not the project's Factory is on.
    expect(waiting).toContain(">Open Factory</button>");
    expect(html).toContain(">Open Factory</button>");
    expect(withWork(approved, work(task("factory-attention")).controls)).toContain(
      ">Open Factory</button>",
    );
    // Not once the task has left the Factory.
    expect(withWork(approved, work(task("done")).controls)).not.toContain("Open Factory");
    expect(withWork(approved, work(task("running")).controls)).not.toContain("Open Factory");
    expect(withWork(approved, work(task("factory-building")).controls)).toContain(
      "The Factory is working on it: Building.",
    );
    const attention = withWork(approved, work(task("factory-attention")).controls);
    expect(attention).toContain("Needs attention.");
    // A task that needs attention or is done can be run by hand again.
    expect(attention).toMatch(/cds--btn--primary[^>]*>Run Manually/);
    expect(withWork(approved, work(task("done")).controls)).toContain("Done.");
    expect(withWork(approved, work(task("done")).controls)).toContain("Run Manually");
    expect(withWork(approved, work(task("running")).controls)).toContain("Running.");
    // Back to Ready needs Project Tasks.
    const { back: _back, ...noTasks } = work(task("done")).controls;
    expect(withWork(approved, noTasks)).not.toContain("Back to Ready");
  });

  it("words each status of the spec's task", () => {
    expect(planStatusNote(undefined, true)).toBe(
      "Every step is approved. Add To Factory Queue lets this project's Factory build it unattended. Run Manually opens a workflow with the plan's tasks that you review and start.",
    );
    expect(planStatusNote(task("ready", false), true)).toContain(
      "This project's Factory is off, so a queued spec waits until you turn it on.",
    );
    expect(planStatusNote(task("ready", false), false)).not.toContain("Factory is off");
    expect(planStatusNote(task("factory-review"), true)).toBe(
      "The Factory is working on it: In review.",
    );
    expect(planStatusNote(task("factory-deploying"), true)).toBe(
      "The Factory is working on it: Deploying.",
    );
    expect(planStatusNote(task("spec"), true)).toBe("Spec.");
  });

  it("shows how the saved workflow stands once the task has left Ready", () => {
    const running = work(task("running")).controls;
    const ready = { state: "ready" as const, value: planRunView(record("running")) };
    const html = withWork(linked, running, { view: ready });
    expect(html).toContain("Running. Workflow: Running.");
    expect(html).toContain("Open workflow");
    expect(html).not.toContain("The spec changed");
    expect(withWork(linked, running, { view: { state: "loading" } })).not.toContain("Workflow:");
    const failed = withWork(linked, work(task("factory-attention")).controls, {
      view: { state: "ready", value: planRunView(record("failed")) },
    });
    expect(failed).toContain("Workflow: Failed.");
    expect(failed).toContain("Run Manually");
    const gone = withWork(linked, running, {
      view: { state: "failed", error: "This workflow no longer exists" },
    });
    expect(gone).toContain("Could not read the workflow. This workflow no longer exists");
    expect(withWork({ ...linked, revision: 6 }, running, { view: ready })).toContain(
      "The spec changed after this workflow started",
    );
    // While the task is Ready again, the old workflow is not shown.
    const again = withWork(linked, work(task("ready")).controls, { view: ready });
    expect(again).not.toContain("Open workflow");
    expect(again).not.toContain("Workflow:");
    // With no task read (Tasks plugin off, or still loading), the started workflow still shows.
    const unknown = withWork(linked, undefined, { view: ready });
    expect(unknown).toContain("Workflow: Running.");
    expect(unknown).toContain("Open workflow");
    // Open workflow opens the saved one.
    const opened: string[] = [];
    buttons({
      spec: linked,
      busy: false,
      run: { ...runControls, open: (id: string) => opened.push(id) },
      view: ready,
      work: running,
    })
      .get("Open workflow")
      ?.props.onClick?.();
    expect(opened).toEqual([workflowId]);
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
