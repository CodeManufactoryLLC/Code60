import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type WorkflowDraft, workflowStageProblems } from "../bridge/index.js";
import {
  WorkflowTaskEditor,
  WorkflowTaskPlaceDialog,
  WorkflowTaskRow,
} from "./workflow-task-editor.js";
import {
  type WorkflowTaskDraft,
  type WorkflowTaskEdit,
  workflowTaskListActions,
} from "./workflow-task-list.js";
import {
  placeWorkflowTask,
  rememberedWorkflowStages,
  restagedWorkflowTasks,
  stagedWorkflowTasks,
  unstagedWorkflowTasks,
  type WorkflowStagesMemory,
  type WorkflowTaskPlacing,
  withAddedWorkflowTask,
  withoutWorkflowTask,
  withPlacingNeed,
  withPlacingStage,
  workflowPlacingChoices,
  workflowStageGroups,
  workflowStagesLabel,
  workflowTaskNeededNames,
  workflowTaskPlacing,
  workflowTaskStageProblems,
} from "./workflow-task-stages.js";
import { workflowWizardBlocker } from "./workflow-wizard.js";
import { WorkflowStartSummary } from "./workflow-wizard-pages.js";

const plain = (name: string): WorkflowTaskDraft => ({
  name,
  instructions: `Do ${name}`,
  verify: `${name} is done`,
  checks: [],
});
const placed = (
  id: string,
  stage: number,
  lane: string,
  needs: string[] = [],
): WorkflowTaskDraft => ({ ...plain(id), id, stage, lane, needs });
const where = (tasks: readonly WorkflowTaskDraft[]) =>
  tasks.map((task) => `${task.id}:${task.stage}:${task.lane}`);
const keysOf = (tasks: readonly WorkflowTaskDraft[]) => tasks.map((task) => `k-${task.name}`);
/** Two tasks at the same time, then one that needs both. */
const plan = () => [
  placed("T1", 1, "Lane A"),
  placed("T2", 1, "Lane B"),
  placed("T3", 2, "Lane A", ["T1", "T2"]),
];

describe("placing tasks in stages", () => {
  it("gives each task a stage of its own, so the order of work does not change", () => {
    const staged = stagedWorkflowTasks([plain("A"), plain("B"), plain("C")]);
    expect(where(staged)).toEqual(["T1:1:Lane A", "T2:2:Lane A", "T3:3:Lane A"]);
    expect(staged.every((task) => task.needs?.length === 0)).toBe(true);
    expect(workflowStageProblems(staged)).toEqual([]);
    expect(unstagedWorkflowTasks(staged)).toEqual([plain("A"), plain("B"), plain("C")]);
  });

  it("shares stages evenly when there are more tasks than stages", () => {
    const names = (count: number) => Array.from({ length: count }, (_, at) => plain(`N${at}`));
    const thirteen = stagedWorkflowTasks(names(13));
    expect(where(thirteen).slice(0, 3)).toEqual(["T1:1:Lane A", "T2:1:Lane B", "T3:2:Lane A"]);
    expect(thirteen.at(-1)).toMatchObject({ stage: 7, lane: "Lane A" });
    expect(workflowStageProblems(thirteen)).toEqual([]);
    // The most tasks a workflow may hold still fit in 12 stages and 12 lanes.
    const hundred = stagedWorkflowTasks(names(100));
    expect(hundred.at(-1)).toMatchObject({ stage: 12, lane: "Lane A" });
    expect(workflowStageProblems(hundred)).toEqual([]);
  });

  it("adds a task in a new last stage, or in the last stage when no stage is left", () => {
    expect(withAddedWorkflowTask([plain("A")], plain("B"))).toEqual([plain("A"), plain("B")]);
    const added = withAddedWorkflowTask(plan(), plain("New"));
    expect(added.at(-1)).toMatchObject({ id: "T4", stage: 3, lane: "Lane A", needs: [] });
    const twelve = Array.from({ length: 12 }, (_, at) => placed(`T${at + 1}`, at + 1, "Lane A"));
    const full = withAddedWorkflowTask(twelve, plain("New"));
    expect(full.at(-1)).toMatchObject({ id: "T13", stage: 12, lane: "Lane B" });
    expect(workflowStageProblems(full)).toEqual([]);
    // An id a copied plan already uses is not given twice.
    const taken = [placed("T2", 1, "Lane A")];
    expect(withAddedWorkflowTask(taken, plain("New")).at(-1)?.id).toBe("T3");
  });

  it("removes a task with every need for it, and leaves no empty stage", () => {
    const tasks = plan();
    const next = withoutWorkflowTask(tasks, keysOf(tasks), 0);
    expect(where(next.tasks)).toEqual(["T2:1:Lane B", "T3:2:Lane A"]);
    expect(next.tasks[1]?.needs).toEqual(["T2"]);
    expect(next.keys).toEqual(["k-T2", "k-T3"]);
    const chain = [placed("T1", 1, "Lane A"), placed("T2", 2, "Lane A"), placed("T3", 3, "Lane A")];
    expect(where(withoutWorkflowTask(chain, keysOf(chain), 1).tasks)).toEqual([
      "T1:1:Lane A",
      "T3:2:Lane A",
    ]);
    const flat = [plain("A"), plain("B")];
    expect(withoutWorkflowTask(flat, ["a", "b"], 0)).toEqual({ tasks: [plain("B")], keys: ["b"] });
  });

  it("moves a task and keeps the list in stage order, each task with its key", () => {
    const tasks = plan();
    const moved = placeWorkflowTask(tasks, keysOf(tasks), {
      index: 2,
      stage: 1,
      lane: "Lane C",
      needs: [],
    });
    expect(where(moved.tasks)).toEqual(["T1:1:Lane A", "T2:1:Lane B", "T3:1:Lane C"]);
    // A task moved to a new last stage: the stage it leaves empty is closed.
    const chain = [placed("T1", 1, "Lane A"), placed("T2", 2, "Lane A")];
    const last = placeWorkflowTask(chain, keysOf(chain), {
      index: 0,
      stage: 3,
      lane: "Lane A",
      needs: ["T2"],
    });
    expect(where(last.tasks)).toEqual(["T2:1:Lane A", "T1:2:Lane A"]);
    expect(last.keys).toEqual(["k-T2", "k-T1"]);
    expect(workflowStageProblems(last.tasks)).toEqual([]);
  });
});

describe("the stage and lane dialog", () => {
  it("starts from where the task sits and offers every stage and one new one", () => {
    const tasks = plan();
    const placing = workflowTaskPlacing(tasks, 1);
    expect(placing).toEqual({ index: 1, stage: 1, lane: "Lane B", needs: [] });
    const choices = workflowPlacingChoices(tasks, placing);
    expect(choices.stages.map((stage) => stage.label)).toEqual([
      "Stage 1",
      "Stage 2",
      "Stage 3 (new)",
    ]);
    // A lane another task holds in this stage cannot be chosen, and says who holds it.
    expect(choices.lanes.slice(0, 3)).toEqual([
      { value: "Lane A", label: "Lane A (task 1)", disabled: true },
      { value: "Lane B", label: "Lane B", disabled: false },
      { value: "Lane C", label: "Lane C", disabled: false },
    ]);
    expect(choices.lanes).toHaveLength(12);
    expect(choices.needs).toEqual([]);
  });

  it("offers no new stage to a task that is already alone in the last one, or past stage 12", () => {
    const tasks = plan();
    const last = workflowPlacingChoices(tasks, workflowTaskPlacing(tasks, 2));
    expect(last.stages.map((stage) => stage.label)).toEqual(["Stage 1", "Stage 2"]);
    const twelve = Array.from({ length: 13 }, (_, at) =>
      placed(`T${at + 1}`, Math.min(at + 1, 12), at === 12 ? "Lane B" : "Lane A"),
    );
    expect(workflowPlacingChoices(twelve, workflowTaskPlacing(twelve, 0)).stages).toHaveLength(12);
  });

  it("keeps the lane when it is free in the chosen stage, and picks a free one when it is not", () => {
    const tasks = plan();
    const third = workflowTaskPlacing(tasks, 2);
    expect(withPlacingStage(tasks, third, 1)).toMatchObject({ stage: 1, lane: "Lane C" });
    const second = workflowTaskPlacing(tasks, 1);
    expect(withPlacingStage(tasks, second, 2)).toMatchObject({ stage: 2, lane: "Lane B" });
    // A stage whose twelve lanes are all held is marked full and cannot be chosen.
    const full = [
      ...Array.from({ length: 12 }, (_, at) =>
        placed(`T${at + 1}`, 1, `Lane ${String.fromCharCode(65 + at)}`),
      ),
      placed("T13", 2, "Lane A"),
    ];
    const stages = workflowPlacingChoices(full, workflowTaskPlacing(full, 12)).stages;
    expect(stages[0]).toEqual({ value: 1, label: "Stage 1 (full)", disabled: true });
    expect(withPlacingStage(full, workflowTaskPlacing(full, 12), 1).lane).toBe("Lane A");
  });

  it("lists the earlier tasks, and marks a ticked one that is no longer earlier", () => {
    const tasks = plan();
    const third = workflowTaskPlacing(tasks, 2);
    expect(workflowPlacingChoices(tasks, third).needs).toEqual([
      { id: "T1", label: "1. T1", checked: true, problem: null },
      { id: "T2", label: "2. T2", checked: true, problem: null },
    ]);
    const cleared = withPlacingNeed(third, "T1", false);
    expect(cleared.needs).toEqual(["T2"]);
    expect(withPlacingNeed(cleared, "T1", true).needs).toEqual(["T2", "T1"]);
    const moved = workflowPlacingChoices(tasks, withPlacingStage(tasks, third, 1)).needs;
    expect(moved.map((need) => need.problem)).toEqual([
      "In the same stage. Clear it, or move this task to a later stage.",
      "In the same stage. Clear it, or move this task to a later stage.",
    ]);
    // A lane with a name of its own, as a copied plan may have, stays on offer.
    const named = [placed("T1", 1, "Backend")];
    expect(workflowPlacingChoices(named, workflowTaskPlacing(named, 0)).lanes.at(-1)).toEqual({
      value: "Backend",
      label: "Backend",
      disabled: false,
    });
  });

  it("shows two selects and a checkbox for each earlier task", () => {
    const tasks = plan();
    const placement = workflowTaskListActions(host(tasks)).placement;
    const html = renderToStaticMarkup(
      <WorkflowTaskPlaceDialog
        tasks={tasks}
        placing={workflowTaskPlacing(tasks, 2)}
        placement={placement}
      />,
    );
    expect(html).toContain("Task 3: Stage and lane");
    expect(html.match(/<select/g)).toHaveLength(2);
    expect(html).toMatch(/<option value="2" selected="">Stage 2<\/option>/);
    expect(html).toContain("Earlier tasks it needs");
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).toMatch(/>Save</);
    const first = renderToStaticMarkup(
      <WorkflowTaskPlaceDialog
        tasks={tasks}
        placing={workflowTaskPlacing(tasks, 0)}
        placement={placement}
      />,
    );
    expect(first).toContain("No task is in an earlier stage.");
    const wrong = renderToStaticMarkup(
      <WorkflowTaskPlaceDialog
        tasks={tasks}
        placing={withPlacingStage(tasks, workflowTaskPlacing(tasks, 2), 1)}
        placement={placement}
      />,
    );
    expect(wrong).toContain("In the same stage. Clear it, or move this task to a later stage.");
  });
});

describe("stage problems, said next to the task", () => {
  it("finds nothing wrong with a plan without stages or a correct one", () => {
    expect(workflowTaskStageProblems([plain("A"), plain("B")])).toEqual([null, null]);
    expect(workflowTaskStageProblems(plan())).toEqual([null, null, null]);
  });

  it("names the task that causes each problem the engine would refuse the plan for", () => {
    const cases: WorkflowTaskDraft[][] = [
      [placed("T1", 1, "Lane A"), placed("T2", 1, "Lane A")],
      [placed("T1", 1, "Lane A"), placed("T2", 1, "Lane B", ["T1"])],
      [placed("T1", 1, "Lane A", ["T2"]), placed("T2", 2, "Lane A")],
      [placed("T1", 1, "Lane A", ["T9"])],
      [placed("T1", 1, "Lane A"), plain("B")],
      [placed("T1", 1, "Lane A"), placed("T1", 2, "Lane A")],
    ];
    expect(cases.map((tasks) => workflowTaskStageProblems(tasks))).toEqual([
      [null, "Task 1 already uses Lane A in this stage. Choose another lane."],
      [null, "Needs task 1, which is in the same stage. Move one of them, or remove the need."],
      ["Needs task 2, which is in a later stage. Move one of them, or remove the need.", null],
      ["Needs a task that is no longer in the list. Remove the need."],
      [null, "Has no stage and lane yet. Choose them under Stage and lane."],
      [null, "Has the same id as task 1. Turn Run tasks in stages off and on again."],
    ]);
    // Each of these is a plan the contract refuses, and a correct plan is refused by neither.
    for (const tasks of cases) expect(workflowStageProblems(tasks).length).toBeGreaterThan(0);
  });

  it("holds the wizard on the Tasks page until the stages are right", () => {
    const state = (tasks: WorkflowDraft["tasks"]) => ({
      repositorySelected: true,
      providerSelected: true,
      tasks,
    });
    expect(workflowWizardBlocker(2, state(plan()))).toBeNull();
    expect(
      workflowWizardBlocker(2, state([placed("T1", 1, "Lane A"), placed("T2", 1, "Lane A")])),
    ).toBe("Fix the stage problems shown on the tasks to continue.");
    // An unfinished task is said first: it is the nearer thing to do.
    expect(
      workflowWizardBlocker(
        2,
        state([placed("T1", 1, "Lane A"), { ...placed("T2", 1, "Lane A"), verify: "" }]),
      ),
    ).toBe("Every task needs a name, instructions and verification criteria.");
  });
});

describe("stages remembered while the page is open", () => {
  it("puts every task back where it sat when stages are turned on again", () => {
    const tasks = plan();
    const keys = keysOf(tasks);
    const memory = rememberedWorkflowStages(tasks, keys);
    const flat = unstagedWorkflowTasks(tasks);
    expect(restagedWorkflowTasks(flat, keys, memory)).toEqual({ tasks, keys });
  });

  it("restores what is left after a task was removed, without the need for it", () => {
    const tasks = plan();
    const memory = rememberedWorkflowStages(tasks, keysOf(tasks));
    const flat = unstagedWorkflowTasks(tasks).slice(1);
    const restored = restagedWorkflowTasks(flat, ["k-T2", "k-T3"], memory);
    expect(where(restored.tasks)).toEqual(["T2:1:Lane B", "T3:2:Lane A"]);
    expect(restored.tasks[1]?.needs).toEqual(["T2"]);
  });

  it("starts afresh when nothing is remembered or a task is new", () => {
    const tasks = plan();
    const keys = keysOf(tasks);
    const flat = unstagedWorkflowTasks(tasks);
    const fresh = ["T1:1:Lane A", "T2:2:Lane A", "T3:3:Lane A"];
    expect(where(restagedWorkflowTasks(flat, keys, null).tasks)).toEqual(fresh);
    const memory = rememberedWorkflowStages(tasks.slice(0, 2), keys.slice(0, 2));
    expect(where(restagedWorkflowTasks(flat, keys, memory).tasks)).toEqual(fresh);
    // What is remembered is used only when nothing is wrong with it.
    const clash: WorkflowStagesMemory = new Map([
      ["k-T1", { id: "T1", stage: 1, lane: "Lane A", needs: [] }],
      ["k-T2", { id: "T2", stage: 1, lane: "Lane A", needs: [] }],
      ["k-T3", { id: "T3", stage: 2, lane: "Lane A", needs: [] }],
    ]);
    expect(where(restagedWorkflowTasks(flat, keys, clash).tasks)).toEqual(fresh);
  });
});

describe("what the pages show for stages", () => {
  it("groups the list by stage and says how many tasks run together", () => {
    expect(workflowStageGroups([plain("A"), plain("B")])).toEqual([
      { stage: null, note: "", indices: [0, 1] },
    ]);
    expect(workflowStageGroups(plan())).toEqual([
      { stage: 1, note: "2 tasks at the same time", indices: [0, 1] },
      { stage: 2, note: "1 task, after stage 1", indices: [2] },
    ]);
    expect(workflowStagesLabel([plain("A")])).toBeNull();
    expect(workflowStagesLabel(plan())).toBe("2 stages, 3 tasks");
    expect(workflowStagesLabel([placed("T1", 1, "Lane A")])).toBe("1 stage, 1 task");
  });

  it("names the tasks a task needs by number and name", () => {
    const tasks = plan();
    expect(workflowTaskNeededNames(tasks, tasks[2] as WorkflowTaskDraft)).toBe("1. T1, 2. T2");
    expect(workflowTaskNeededNames(tasks, tasks[0] as WorkflowTaskDraft)).toBe("None");
    expect(workflowTaskNeededNames(tasks, placed("T4", 3, "Lane A", ["T9"]))).toBe("T9");
  });

  it("offers the switch only where asked, and shows it on for a plan with stages", () => {
    const render = (tasks: WorkflowTaskDraft[], stages: boolean) =>
      renderToStaticMarkup(
        <WorkflowTaskEditor tasks={tasks} stages={stages} onChange={() => {}} />,
      );
    expect(render([plain("A")], false)).not.toContain("Run tasks in stages");
    const off = render([plain("A"), plain("B")], true);
    expect(off).toContain("Run tasks in stages");
    expect(off).toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(off).toContain('aria-label="About stages"');
    expect(off).not.toContain("<h3>");
    const on = render(plan(), true);
    expect(on).toMatch(/role="switch"[^>]*aria-checked="true"/);
    expect(on).toContain("<h3>Stage 1</h3><span>2 tasks at the same time</span>");
    expect(on).toContain("<h3>Stage 2</h3><span>1 task, after stage 1</span>");
    expect(on).toContain('<ol class="workflow-task-editor" start="3">');
    expect(on).toContain('<span class="workflow-task-lane">Lane B</span>');
    // A plan with stages always shows the switch, so it can be seen and turned off.
    expect(render(plan(), false)).toContain("Run tasks in stages");
  });

  it("shows a task's stage, lane and needs in its details, and a problem on its row", () => {
    const row = workflowTaskListActions(host(plan())).row(2);
    const html = (place: { problem: string | null; needed: string }) =>
      renderToStaticMarkup(
        <WorkflowTaskRow
          panelId="panel"
          task={plan()[2] as WorkflowTaskDraft}
          number={3}
          open
          disabled={false}
          row={row}
          place={place}
        />,
      );
    const fine = html({ problem: null, needed: "1. T1, 2. T2" });
    expect(fine).toContain("<h4>Stage and lane</h4>");
    expect(fine).toContain('aria-label="Edit task 3 stage and lane"');
    expect(fine).toContain("Stage 2, Lane A");
    expect(fine).toContain("Earlier tasks it needs: 1. T1, 2. T2");
    expect(fine).not.toContain("data-incomplete");
    const wrong = html({ problem: "Needs task 2, which is in the same stage.", needed: "2. T2" });
    expect(wrong).toContain('data-incomplete="true"');
    expect(wrong).toContain("Needs task 2, which is in the same stage.");
  });

  it("says on Start what a workflow with stages does, and where each task sits", () => {
    const summary = (tasks: WorkflowDraft["tasks"]) =>
      renderToStaticMarkup(
        <WorkflowStartSummary
          formId="form"
          draft={{
            name: "Release",
            repositoryToken: "22222222-2222-4222-8222-222222222222",
            provider: "claude",
            tasks,
            repairs: 2,
            retries: 2,
            autoApprove: true,
          }}
          repositoryLabel="/work/project"
          providerLabel="Claude"
        />,
      );
    const staged = summary(plan());
    expect(staged).toContain("<dt>Stages</dt><dd>2 stages, 3 tasks</dd>");
    expect(staged).toContain("Each lane works in its own copy of the project.");
    expect(staged).toContain("<dt>Tasks at once</dt><dd>4</dd>");
    expect(staged).toContain(
      '<summary><span>T3<span class="workflow-review-place">Stage 2, Lane A</span></span></summary>',
    );
    const flat = summary([plain("A")]);
    expect(flat).not.toContain("<dt>Stages</dt>");
    expect(flat).toContain("Dedicated worktree; continues while the browser is closed");
    expect(flat).toContain("<summary>A</summary>");
  });
});

/** The state a task editor holds, for calling its actions without a browser. */
function host(tasks: WorkflowTaskDraft[]) {
  const state = {
    tasks,
    keys: { current: keysOf(tasks) },
    open: new Set<string>(),
    editing: null as WorkflowTaskEdit | null,
    placing: null as WorkflowTaskPlacing | null,
    memory: { current: null as WorkflowStagesMemory | null },
    setOpen(next: Set<string>) {
      state.open = next;
    },
    setEditing(next: WorkflowTaskEdit | null) {
      state.editing = next;
    },
    setPlacing(next: WorkflowTaskPlacing | null) {
      state.placing = next;
    },
    onChange(next: WorkflowTaskDraft[]) {
      state.tasks = next;
    },
    newKey: () => `k-new-${state.keys.current.length}`,
  };
  return state;
}

describe("task list actions with stages", () => {
  const event = (value: string) => ({ target: { value } });

  it("turns stages off and on again without losing where the tasks sat", () => {
    const state = host(plan());
    workflowTaskListActions(state).setStaged(false);
    expect(state.tasks).toEqual(unstagedWorkflowTasks(plan()));
    workflowTaskListActions(state).setStaged(true);
    expect(state.tasks).toEqual(plan());
    const fresh = host([plain("A"), plain("B")]);
    workflowTaskListActions(fresh).setStaged(true);
    expect(where(fresh.tasks)).toEqual(["T1:1:Lane A", "T2:2:Lane A"]);
  });

  it("moves a task from its dialog only on Save, and keeps its row open", () => {
    const state = host(plan());
    state.open = new Set(["k-T3"]);
    workflowTaskListActions(state).row(2).editPlace();
    expect(state.placing).toEqual({ index: 2, stage: 2, lane: "Lane A", needs: ["T1", "T2"] });
    workflowTaskListActions(state).placement.setStage(event("1"));
    workflowTaskListActions(state).placement.setNeed("T1", false);
    workflowTaskListActions(state).placement.setNeed("T2", false);
    workflowTaskListActions(state).placement.setLane(event("Lane D"));
    expect(state.tasks).toEqual(plan());
    workflowTaskListActions(state).placement.save();
    expect(where(state.tasks)).toEqual(["T1:1:Lane A", "T2:1:Lane B", "T3:1:Lane D"]);
    expect(state.placing).toBeNull();
    expect(state.open.has("k-T3")).toBe(true);

    workflowTaskListActions(state).row(0).editPlace();
    workflowTaskListActions(state).placement.setStage(event("2"));
    workflowTaskListActions(state).placement.cancel();
    expect(state.placing).toBeNull();
    expect(where(state.tasks)[0]).toBe("T1:1:Lane A");
    // With no dialog open the dialog's actions do nothing.
    workflowTaskListActions(state).placement.setStage(event("2"));
    workflowTaskListActions(state).placement.setLane(event("Lane E"));
    workflowTaskListActions(state).placement.setNeed("T1", true);
    workflowTaskListActions(state).placement.save();
    expect(state.placing).toBeNull();
  });

  it("places an added task and closes the gap a removed one leaves", () => {
    const state = host(plan());
    workflowTaskListActions(state).add();
    workflowTaskListActions(state).editor.setText(event("Ship"));
    workflowTaskListActions(state).editor.save();
    expect(state.tasks.at(-1)).toMatchObject({ name: "Ship", id: "T4", stage: 3, lane: "Lane A" });
    expect(state.keys.current).toHaveLength(4);
    state.open = new Set(["k-T3"]);
    workflowTaskListActions(state).row(2).remove();
    expect(where(state.tasks)).toEqual(["T1:1:Lane A", "T2:1:Lane B", "T4:2:Lane A"]);
    expect(state.keys.current).toEqual(["k-T1", "k-T2", "k-new-3"]);
    expect(state.open.has("k-T3")).toBe(false);
  });
});
