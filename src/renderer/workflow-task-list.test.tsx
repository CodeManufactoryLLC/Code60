import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  emptyWorkflowTask,
  WorkflowTaskDialog,
  WorkflowTaskEditor,
  WorkflowTaskRow,
} from "./workflow-task-editor.js";
import {
  type WorkflowTaskDraft,
  type WorkflowTaskEdit,
  workflowDeliveryRows,
  workflowLimitRows,
  workflowTaskChecks,
  workflowTaskEditTitle,
  workflowTaskListActions,
  workflowTaskNeeds,
  workflowTasksInitiallyOpen,
} from "./workflow-task-list.js";

const task = (name: string, patch: Partial<WorkflowTaskDraft> = {}): WorkflowTaskDraft => ({
  name,
  instructions: "Do it",
  verify: "Check it",
  checks: [],
  ...patch,
});

function harness(tasks: WorkflowTaskDraft[], open: string[] = []) {
  const state = {
    tasks,
    keys: { current: tasks.map((_, index) => `k${index}`) },
    open: new Set(open),
    editing: null as WorkflowTaskEdit | null,
  };
  const actions = () =>
    workflowTaskListActions({
      tasks: state.tasks,
      keys: state.keys,
      open: state.open,
      editing: state.editing,
      placing: null,
      memory: { current: null },
      setPlacing: () => {},
      setOpen: (next) => {
        state.open = next;
      },
      setEditing: (next) => {
        state.editing = next;
      },
      onChange: (next) => {
        state.tasks = next;
      },
      newKey: () => `k${state.keys.current.length}`,
    });
  return { state, actions };
}

const event = (value: string) => ({ target: { value } });

describe("workflow task list model", () => {
  it("says what a task still needs", () => {
    expect(workflowTaskNeeds(task("Build"))).toBeNull();
    expect(workflowTaskNeeds(task("Build", { verify: " " }))).toBe("Needs verification criteria");
    expect(workflowTaskNeeds(task("", { instructions: "" }))).toBe("Needs a name and instructions");
    expect(workflowTaskNeeds(emptyWorkflowTask())).toBe(
      "Needs a name, instructions and verification criteria",
    );
  });

  it("parses check commands", () => {
    expect(workflowTaskChecks(" npm test \n\n  \nnpm run lint\n")).toEqual([
      "npm test",
      "npm run lint",
    ]);
  });
});

describe("workflow task dialogs", () => {
  it("starts only incomplete tasks expanded", () => {
    const open = workflowTasksInitiallyOpen([task("A"), emptyWorkflowTask()], ["k0", "k1"]);
    expect([...open]).toEqual(["k1"]);
  });

  it("titles each dialog by task and field", () => {
    expect(workflowTaskEditTitle({ index: null, field: "name", text: "" })).toBe("New task");
    expect(workflowTaskEditTitle({ index: 1, field: "verify", text: "" })).toBe(
      "Task 2: Verification criteria",
    );
  });
});

describe("workflow task list actions", () => {
  it("expands, collapses and toggles rows", () => {
    const { state, actions } = harness([task("A"), task("B")]);
    actions().expandAll();
    expect([...state.open]).toEqual(["k0", "k1"]);
    actions().row(0).toggle();
    expect([...state.open]).toEqual(["k1"]);
    actions().row(0).toggle();
    expect(state.open.has("k0")).toBe(true);
    actions().collapseAll();
    expect(state.open.size).toBe(0);
    actions().row(5).toggle();
    expect(state.open.size).toBe(0);
  });

  it("removes a task, its key and its open state", () => {
    const { state, actions } = harness([task("A"), task("B")], ["k0", "k1"]);
    actions().row(0).remove();
    expect(state.tasks).toEqual([task("B")]);
    expect(state.keys.current).toEqual(["k1"]);
    expect([...state.open]).toEqual(["k1"]);
    actions().collapseAll();
    actions().row(0).remove();
    expect(state.tasks).toEqual([]);
  });

  it("opens one field at a time and applies it only on save", () => {
    const { state, actions } = harness([task("A"), task("B", { checks: ["npm test"] })]);
    actions().row(7).editName();
    expect(state.editing).toBeNull();
    actions().row(1).editInstructions();
    expect(state.editing).toEqual({ index: 1, field: "instructions", text: "Do it" });
    actions().editor.setText(event("Build it"));
    expect(state.tasks[1]?.instructions).toBe("Do it");
    actions().editor.save();
    expect(state.editing).toBeNull();
    actions().row(1).editVerify();
    actions().editor.setText(event("Prove it"));
    actions().editor.save();
    actions().row(1).editName();
    expect(state.editing?.text).toBe("B");
    actions().editor.setText(event("Renamed"));
    actions().editor.save();
    actions().row(1).editChecks();
    expect(state.editing).toEqual({ index: 1, field: "checks", text: "npm test" });
    actions().editor.setText(event("npm test\n\nnpm run lint\n"));
    expect(state.editing?.text).toBe("npm test\n\nnpm run lint\n");
    actions().editor.save();
    expect(state.tasks).toEqual([
      task("A"),
      {
        name: "Renamed",
        instructions: "Build it",
        verify: "Prove it",
        checks: ["npm test", "npm run lint"],
      },
    ]);
  });

  it("discards dialog changes on cancel", () => {
    const { state, actions } = harness([task("A")]);
    actions().row(0).editName();
    actions().editor.setText(event("Changed"));
    actions().editor.cancel();
    expect(state.editing).toBeNull();
    expect(state.tasks).toEqual([task("A")]);
  });

  it("adds a named task, expanded, only when the dialog is saved", () => {
    const { state, actions } = harness([task("A")]);
    actions().add();
    expect(state.editing).toEqual({ index: null, field: "name", text: "" });
    actions().editor.cancel();
    expect(state.tasks).toHaveLength(1);
    actions().add();
    actions().editor.setText(event("B"));
    actions().editor.save();
    expect(state.tasks).toEqual([task("A"), { ...emptyWorkflowTask(), name: "B" }]);
    expect(state.keys.current).toEqual(["k0", "k1"]);
    expect([...state.open]).toEqual(["k1"]);
  });

  it("saves on Enter for a name and on Command or Control with Enter for text", () => {
    const { state, actions } = harness([task("A")]);
    const key = (init: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean }>) => {
      const sent = { key: "Enter", metaKey: false, ctrlKey: false, prevented: 0, ...init };
      actions().editor.keyDown({ ...sent, preventDefault: () => sent.prevented++ });
      return sent.prevented;
    };
    actions().row(0).editInstructions();
    actions().editor.setText(event("Saved"));
    expect(key({})).toBe(0);
    expect(key({ key: "s", metaKey: true })).toBe(0);
    expect(state.editing).not.toBeNull();
    expect(key({ ctrlKey: true })).toBe(1);
    expect(state.tasks[0]?.instructions).toBe("Saved");
    actions().row(0).editName();
    actions().editor.setText(event("Named"));
    expect(key({})).toBe(1);
    expect(state.tasks[0]?.name).toBe("Named");
    // With no dialog open, the editor actions do nothing.
    actions().editor.setText(event("Ignored"));
    actions().editor.save();
    expect(key({})).toBe(0);
    expect(key({ metaKey: true })).toBe(1);
    expect(state.tasks[0]?.name).toBe("Named");
  });
});

describe("workflow task editor", () => {
  const render = (tasks: WorkflowTaskDraft[], disabled = false) =>
    renderToStaticMarkup(
      <WorkflowTaskEditor tasks={tasks} disabled={disabled} onChange={() => {}} />,
    );

  it("shows tasks as read-only summaries with an edit action", () => {
    const html = render([
      task("Repair parser", { checks: ["npm test"] }),
      task("Document behavior", { instructions: "Update examples", verify: "Read them" }),
    ]);
    expect(html).toContain("Expand all");
    expect(html).toMatch(/workflow-task-title">Repair parser</);
    // Collapsed rows show only the title, never any of the task's text.
    expect(html).not.toContain("Do it");
    expect(html).not.toContain("Check it");
    expect(html).not.toContain("npm test");
    expect(html).not.toContain("workflow-task-body");
    expect(html).not.toContain("Move task");
    expect(html).toContain('aria-label="Edit task 2 name"');
    expect(html).toContain('aria-label="Show task 1 details"');
    expect(html).not.toMatch(/<(input|textarea)/);
    expect(html).not.toContain("workflow-task-needs");
  });

  it("expands an incomplete task with an edit button per section and no field", () => {
    const html = render([emptyWorkflowTask()]);
    expect(html).not.toContain("Expand all");
    expect(html).toContain("Untitled task");
    expect(html).toContain("Needs a name, instructions and verification criteria");
    expect(html).toContain('data-incomplete="true"');
    for (const action of ["name", "instructions", "verification criteria", "check commands"])
      expect(html).toContain(`aria-label="Edit task 1 ${action}"`);
    expect(html).not.toMatch(/<(input|textarea)/);
    expect(html).not.toContain("workflow-task-summary");
  });

  it("disables every change on request", () => {
    const html = render([task("A"), task("B")], true);
    expect(html).toMatch(/aria-label="Edit task 1 name"[^>]*disabled/);
    expect(html).toMatch(/aria-label="Remove task 1"[^>]*disabled/);
    expect(html).toMatch(/workflow-task-add[^>]*disabled/);
  });

  it("shows an expanded task's full text read-only", () => {
    const row = harness([task("A")])
      .actions()
      .row(0);
    const html = (value: WorkflowTaskDraft) =>
      renderToStaticMarkup(
        <WorkflowTaskRow panelId="panel" task={value} number={1} open disabled={false} row={row} />,
      );
    const full = html(task("A", { checks: ["npm test", "npm run lint"] }));
    expect(full).toContain('aria-label="Hide task 1 details"');
    expect(full).toMatch(/<h4>Implementation instructions<\/h4>.*section-text">Do it</);
    expect(full).toMatch(/<h4>Verification criteria<\/h4>.*section-text">Check it</);
    expect(full).toContain('aria-label="Edit task 1 check commands"');
    expect(full).toMatch(/workflow-task-commands">npm test\nnpm run lint</);
    expect(full).not.toMatch(/<(input|textarea)/);
    expect(full).not.toContain("workflow-task-summary");
    const empty = html(emptyWorkflowTask());
    expect(empty).toContain("<em>None yet</em>");
    expect(empty).toContain("<em>None</em>");
  });

  it("gives each part its own single-field dialog", () => {
    const { actions } = harness([task("A")]);
    const html = (editing: WorkflowTaskEdit) =>
      renderToStaticMarkup(<WorkflowTaskDialog editing={editing} editor={actions().editor} />);
    const text = html({ index: 1, field: "instructions", text: "Build it" });
    expect(text).toContain("Task 2: Implementation instructions");
    expect(text).toContain("workflow-task-dialog-full");
    expect(text.match(/<textarea/g)).toHaveLength(1);
    expect(text).not.toContain("<input");
    expect(text).toContain("Build it");
    expect(text).toContain("What the agent should do.");
    expect(text).toMatch(/>Save</);
    const checks = html({ index: 0, field: "checks", text: "npm test" });
    expect(checks).toContain("Task 1: Check commands");
    expect(checks).toContain("workflow-task-checks");
    const name = html({ index: null, field: "name", text: "" });
    expect(name).toContain("New task");
    expect(name).toContain("Task name");
    expect(name).not.toContain("<textarea");
    expect(name).not.toContain("workflow-task-dialog-full");
    expect(name).toMatch(/>Add task</);
  });
});

describe("workflowLimitRows", () => {
  it("shows what each limit has used of what it allows, and what a person added", () => {
    expect(
      workflowLimitRows(
        {
          limits: [
            { kind: "time", used: 61, allowed: 90, added: 45 },
            { kind: "retries", taskIndex: 1, used: 1, allowed: 1, added: 0 },
            { kind: "retries", taskIndex: 0, used: 3, allowed: 4, added: 2 },
            { kind: "retries", taskIndex: 9, used: 0, allowed: 1, added: 1 },
          ],
        },
        [{ name: "Parser" }, { name: "Printer" }],
      ),
    ).toEqual([
      { label: "Running time", value: "61 of 90 minutes (45 minutes added)" },
      { label: "Retries: Printer", value: "1 of 1 retry" },
      { label: "Retries: Parser", value: "3 of 4 retries (2 retries added)" },
      { label: "Retries", value: "0 of 1 retry (1 retry added)" },
    ]);
    expect(workflowLimitRows({}, [])).toEqual([]);
    expect(workflowLimitRows(undefined, [])).toEqual([]);
  });
});

describe("workflowDeliveryRows", () => {
  it("lists each step taken with the finished work, in order, with its latest note", () => {
    expect(
      workflowDeliveryRows({
        delivery: [
          { stage: "push and pull request", note: "Pushed code60/factory-7.", at: "t1" },
          { stage: "review", note: "The reviewer approved commit abc1234.", at: "t2" },
        ],
      }),
    ).toEqual([
      { label: "After the build 1: push and pull request", value: "Pushed code60/factory-7." },
      { label: "After the build 2: review", value: "The reviewer approved commit abc1234." },
    ]);
    expect(workflowDeliveryRows({})).toEqual([]);
    expect(workflowDeliveryRows(undefined)).toEqual([]);
  });
});
