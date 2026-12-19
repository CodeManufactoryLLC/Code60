import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FACTORY_LINE_DEFAULTS,
  type FactoryLineGate,
  type ProjectTask,
} from "../src/bridge/index.js";

const runtime = vi.hoisted(() => ({
  current: undefined as
    | ReturnType<typeof import("./support/hook-harness.js").createHookHarness>
    | undefined,
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const { createHookHarness } = await import("./support/hook-harness.js");
  runtime.current = createHookHarness();
  const hooks = runtime.current.hooks;
  return {
    ...actual,
    ...hooks,
    // The line keeps its re-render counter in a reducer.
    useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S) {
      const [state, set] = hooks.useState(initial);
      return [state, (action: A) => set((current: S) => reducer(current, action))] as const;
    },
  };
});

import { Modal } from "../src/renderer/modal.js";
import {
  BackpressureDialog,
  FactoryGateDialog,
} from "../src/renderer/plugins/factory/factory-gate-dialog.js";
import type { LineRow } from "../src/renderer/plugins/factory/factory-line.js";
import {
  backpressureWarning,
  gateLabel,
  lineAtLimit,
  lineCountText,
  parseGateDraft,
  playTarget,
} from "../src/renderer/plugins/factory/factory-line-gates.js";
import {
  FactoryLine,
  FactoryLineFlow,
  FactoryLineStage,
} from "../src/renderer/plugins/factory/factory-line-view.js";
import { FactoryLineWork } from "../src/renderer/plugins/factory/factory-line-work.js";
import { useFactorySpecSelection } from "../src/renderer/plugins/factory/factory-spec-dialog.js";
import { RELEASE_LABELS, specAdvance } from "../src/renderer/plugins/spec-trajectory.js";
import type { ProjectTasksApi } from "../src/renderer/plugins/tasks/project-tasks-session.js";
import { elements } from "./support/hook-harness.js";

/** Opens no web link: these tests do not follow a pull request to GitHub. */
const noLink = async () => true;

type Node = ReturnType<typeof elements>[number];
const harness = () => {
  if (!runtime.current) throw new Error("Hook runtime missing");
  return runtime.current;
};
const settle = async () => {
  for (let turn = 0; turn < 12; turn++) await Promise.resolve();
};
const text = (node: unknown): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(text).join("")
      : node && typeof node === "object" && "props" in node
        ? text((node as Node).props.children)
        : "";
const call = (handler: unknown, ...args: unknown[]) => {
  if (typeof handler !== "function") throw new Error("No handler");
  return handler(...args);
};
/** A dialog's footer buttons: the footer is a prop, so the tree does not hold it. */
const footer = (tree: Node[]) => elements(tree.find((node) => node.type === Modal)?.props.footer);
const byText = (tree: Node[], label: string) => tree.find((node) => text(node) === label);

afterEach(() => {
  harness().unmount();
});

const projectId = "01900000-0000-4000-8000-000000000010";
const gate = (patch: Partial<FactoryLineGate> = {}): FactoryLineGate => ({
  control: "human",
  everyMinutes: 5,
  backpressure: false,
  limit: 5,
  ...patch,
});
const task = { id: "01900000-0000-4000-8000-000000000020", revision: 4 } as ProjectTask;
const row = (fields: Partial<LineRow> = {}): LineRow => ({
  projectId,
  project: "app",
  specId: "01900000-0000-4000-8000-000000000030",
  title: "Inbox alerts",
  updatedAt: "2026-12-16T10:00:00.000Z",
  task,
  ...fields,
});
const gates = (patch: Partial<typeof FACTORY_LINE_DEFAULTS> = {}) => ({
  settings: { ...FACTORY_LINE_DEFAULTS, ...patch },
  revision: 2,
  pulledAt: {},
});

describe("The line's gates in words", () => {
  it("shows a stage's count, with its backpressure limit while backpressure is on", () => {
    expect(lineCountText(5, undefined)).toBe("(5)");
    expect(lineCountText(5, gate())).toBe("(5)");
    expect(lineCountText(5, gate({ backpressure: true, limit: 7 }))).toBe("(5/7)");
    expect(lineAtLimit(gate({ backpressure: true, limit: 7 }), 6)).toBe(false);
    expect(lineAtLimit(gate({ backpressure: true, limit: 7 }), 7)).toBe(true);
    expect(lineAtLimit(gate({ limit: 1 }), 9)).toBe(false);
    expect(gateLabel("factory-review", gate({ control: "system" }))).toBe(
      "System-controlled gate into In review: settings",
    );
    expect(backpressureWarning("factory-building", 3, 3)).toBe(
      "Building holds 3 of its backpressure limit of 3. Pulling another spec in exceeds it.",
    );
  });

  it("pulls a spec into the stage after its own with play, except writing the plan or continuing", () => {
    const offer = (action: NonNullable<LineRow["advance"]>["action"]) => ({
      advance: { action, label: "" },
    });
    expect(playTarget({ ...offer({ kind: "write", step: "intent" }), stage: "intent" })).toBe(
      "requirements",
    );
    expect(
      playTarget({ ...offer({ kind: "write", step: "plan" }), stage: "plan" }),
    ).toBeUndefined();
    expect(playTarget({ ...offer({ kind: "approve" }), stage: "plan" })).toBe("ready");
    expect(playTarget({ ...offer({ kind: "queue" }), stage: "ready" })).toBe("factory-queued");
    expect(playTarget({ ...offer({ kind: "pull" }), stage: "factory-queued" })).toBe(
      "factory-building",
    );
    expect(
      playTarget({ ...offer({ kind: "release", stage: "done" }), stage: "factory-deploying" }),
    ).toBe("done");
    expect(playTarget({ ...offer({ kind: "continue" }), stage: "factory-review" })).toBeUndefined();
    expect(playTarget({ advance: undefined, stage: "done" })).toBeUndefined();
  });

  it("offers play on a spec a gate holds, named for the step it lets the Factory take", () => {
    const place = { stage: "factory-building" as const, stalled: false, byHand: false };
    for (const stage of ["factory-review", "factory-deploying", "done"] as const)
      expect(specAdvance(place, undefined, undefined, stage)).toEqual({
        action: { kind: "release", stage },
        label: RELEASE_LABELS[stage],
      });
    expect(RELEASE_LABELS).toEqual({
      "factory-review": "Send to review",
      "factory-deploying": "Merge",
      done: "Mark done",
    });
    // A stalled spec continues first.
    expect(
      specAdvance({ ...place, stalled: true }, undefined, undefined, "done").action?.kind,
    ).toBe("continue");
  });

  it("checks a gate's numbers only while they are in use", () => {
    const saved = gate({ everyMinutes: 9, limit: 4 });
    expect(
      parseGateDraft(
        { control: "human", everyMinutes: "x", backpressure: false, limit: "" },
        saved,
      ),
    ).toEqual({ gate: saved });
    expect(
      parseGateDraft(
        { control: "system", everyMinutes: "0", backpressure: false, limit: "" },
        saved,
      ),
    ).toMatchObject({ field: "everyMinutes" });
    expect(
      parseGateDraft(
        { control: "system", everyMinutes: "15", backpressure: true, limit: "1.5" },
        saved,
      ),
    ).toMatchObject({ field: "limit" });
    expect(
      parseGateDraft(
        { control: "system", everyMinutes: "15", backpressure: true, limit: "7" },
        saved,
      ),
    ).toEqual({ gate: { control: "system", everyMinutes: 15, backpressure: true, limit: 7 } });
  });
});

describe("A stage's gate on the line", () => {
  const stage = (props: Partial<Parameters<typeof FactoryLineStage>[0]> = {}) =>
    elements(
      harness().render(() =>
        FactoryLineStage({
          group: {
            stage: "factory-building",
            name: "Building",
            rows: [row(), row({ specId: "b" })],
          },
          openLink: noLink,
          onOpenSpec: vi.fn(),
          ...props,
        }),
      ),
    );
  const gateButton = (tree: Node[]) =>
    tree.find((node) => String(node.props.className).includes("factory-line-gate"));

  it("puts a person or the system at the card's upper right", () => {
    const onGate = vi.fn();
    const human = stage({ gate: gate(), onGate });
    expect(gateButton(human)?.props).toMatchObject({
      "aria-label": "Human-controlled gate into Building: settings",
      "aria-haspopup": "dialog",
      title: "Human-controlled gate",
      "data-control": "human",
    });
    expect(elements(gateButton(human)?.props.children)[0]?.props.name).toBe("user");
    call(gateButton(human)?.props.onClick);
    expect(onGate).toHaveBeenCalledOnce();
    harness().unmount();
    const system = stage({ gate: gate({ control: "system" }), onGate });
    expect(elements(gateButton(system)?.props.children)[0]?.props.name).toBe("bot");
    harness().unmount();
    // Without a way to open its settings, the gate shows no button.
    expect(gateButton(stage({ gate: gate() }))).toBeUndefined();
  });

  it("counts against the backpressure limit, and marks a stage past it", () => {
    const count = (tree: Node[]) =>
      tree.find((node) => node.props.className === "factory-line-count");
    expect(text(count(stage()))).toBe("(2)");
    harness().unmount();
    const at = stage({ gate: gate({ backpressure: true, limit: 2 }) });
    expect(text(count(at))).toBe("(2/2)");
    expect(count(at)?.props["data-over"]).toBeUndefined();
    harness().unmount();
    const over = stage({ gate: gate({ backpressure: true, limit: 1 }) });
    expect(text(count(over))).toBe("(2/1)");
    expect(count(over)?.props["data-over"]).toBe("");
  });

  it("opens a gate's settings from its card and saves them for that stage", async () => {
    const onSaveGate = vi.fn(async () => {});
    const groups = [{ stage: "factory-review" as const, name: "In review", rows: [] }];
    const render = () =>
      elements(
        harness().render(() =>
          FactoryLineFlow({
            groups,
            openLink: noLink,
            onOpenSpec: vi.fn(),
            gates: gates(),
            onSaveGate,
          }),
        ),
      );
    const card = render().find((node) => node.type === FactoryLineStage);
    expect(card?.props.gate).toEqual(FACTORY_LINE_DEFAULTS["factory-review"]);
    call(card?.props.onGate);
    const dialog = render().find((node) => node.type === FactoryGateDialog);
    expect(dialog?.props).toMatchObject({
      stage: "factory-review",
      gate: FACTORY_LINE_DEFAULTS["factory-review"],
    });
    const changed = gate({ backpressure: true, limit: 3 });
    await call(dialog?.props.onSave, changed);
    expect(onSaveGate).toHaveBeenCalledWith("factory-review", changed);
    call(dialog?.props.onClose);
    expect(render().some((node) => node.type === FactoryGateDialog)).toBe(false);
    harness().unmount();
    // A line that cannot save shows its gates without opening them.
    const plain = elements(
      harness().render(() =>
        FactoryLineFlow({ groups, openLink: noLink, onOpenSpec: vi.fn(), gates: gates() }),
      ),
    ).find((node) => node.type === FactoryLineStage);
    expect(plain?.props.onGate).toBeUndefined();
  });
});

describe("A gate's settings", () => {
  const dialog = (props: Partial<Parameters<typeof FactoryGateDialog>[0]> = {}) => {
    const onSave = vi.fn(async (_gate: FactoryLineGate) => {});
    const onClose = vi.fn();
    const all = { stage: "factory-building" as const, gate: gate(), onSave, onClose, ...props };
    const render = () => elements(harness().render(() => FactoryGateDialog(all)));
    return { render, onSave: all.onSave, onClose: all.onClose };
  };
  const field = (tree: Node[], label: string) =>
    tree.find((node) => node.props.labelText === label || node.props.label === label);
  const control = (tree: Node[]) => tree.find((node) => node.props.legendText === "Control");

  it("switches a gate to the system with its minutes, and backpressure apart from it", async () => {
    const { render, onSave, onClose } = dialog();
    let tree = render();
    expect(tree.find((node) => node.type === Modal)?.props.title).toBe("7 Building gate");
    expect(text(tree)).toContain("Who moves specs from Queued into Building.");
    expect(field(tree, "Pull a spec every (minutes)")).toBeUndefined();
    call(control(tree)?.props.onChange, "system");
    tree = render();
    expect(text(tree)).toContain("Each Factory starts the build of its first queued spec.");
    call(field(tree, "Pull a spec every (minutes)")?.props.onChange, {}, { value: "0" });
    call(field(tree, "Backpressure")?.props.onChange, true);
    tree = render();
    call(field(tree, "Limit (specs)")?.props.onChange, {}, { value: "3" });
    tree = render();
    // A number out of range keeps the dialog open and says why.
    call(byText(footer(tree), "Save")?.props.onClick);
    await settle();
    tree = render();
    expect(onSave).not.toHaveBeenCalled();
    expect(field(tree, "Pull a spec every (minutes)")?.props).toMatchObject({
      invalid: true,
      invalidText: "Enter a whole number of minutes from 1 to 1440.",
    });
    call(field(tree, "Pull a spec every (minutes)")?.props.onChange, {}, { value: "10" });
    tree = render();
    call(byText(footer(tree), "Save")?.props.onClick);
    await settle();
    expect(onSave).toHaveBeenCalledWith({
      control: "system",
      everyMinutes: 10,
      backpressure: true,
      limit: 3,
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("names the spec's Work Owner, not Relay, as the writer a system gate asks", () => {
    const { render } = dialog({ stage: "design", gate: gate({ control: "system" }) });
    const words = text(render());
    expect(words).toContain(
      "The Work Owner of the spec that waited longest writes its requirements.",
    );
    expect(words).not.toContain("Relay");
  });

  it("says why a save failed and stays open", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("The line's gates changed. Reload and try again.");
    });
    const { render, onClose } = dialog({ onSave });
    call(byText(footer(render()), "Save")?.props.onClick);
    await settle();
    const notice = render().find((node) => node.props.message);
    expect(notice?.props.message).toBe(
      "Could not save the gate. The line's gates changed. Reload and try again.",
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps Intent's gate a person's", () => {
    const { render } = dialog({ stage: "intent" });
    const tree = render();
    expect(control(tree)?.props.disabled).toBe(true);
    expect(text(tree)).toContain("Specs enter Intent only when a person makes one.");
  });
});

describe("Pulling past backpressure", () => {
  const ask = (props: Partial<Parameters<typeof BackpressureDialog>[0]> = {}) =>
    elements(
      harness().render(() =>
        BackpressureDialog({
          stage: "factory-queued",
          message: "Queued holds 2 of its backpressure limit of 2.",
          onPull: vi.fn(),
          onClose: vi.fn(),
          ...props,
        }),
      ),
    );

  it("asks first, and pulls only on Pull anyway", () => {
    const onPull = vi.fn();
    const onClose = vi.fn();
    const tree = ask({ onPull, onClose });
    expect(tree.find((node) => node.type === Modal)?.props.title).toBe(
      "Exceed Queued's backpressure?",
    );
    call(byText(footer(tree), "Cancel")?.props.onClick);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onPull).not.toHaveBeenCalled();
    call(byText(footer(tree), "Pull anyway")?.props.onClick);
    expect(onPull).toHaveBeenCalledOnce();
  });

  it("warns before play pulls a spec into a full stage, and lets a held spec through", async () => {
    const queue = vi.fn(async () => ({ tasks: [] as ProjectTask[] }));
    const onAdvance = vi.fn(async () => ({}));
    const ready = row({
      stage: "ready",
      advance: { action: { kind: "queue" }, label: "Add to Factory queue" },
    });
    const queued = { stage: "factory-queued" as const, name: "Queued", rows: [row(), row()] };
    const api = {
      list: vi.fn(async () => ({ tasks: [] })),
    } as unknown as ProjectTasksApi;
    const render = (limit: number) =>
      elements(
        harness().render(() =>
          FactoryLineWork({
            specSelection: useFactorySpecSelection("db"),
            openLink: noLink,
            api,
            specs: { queue },
            projects: [{ id: projectId, path: "/code/app", active: true, loaded: true }],
            databaseEpoch: 3,
            all: { boards: [{ projectId, tasks: [] }], omitted: 0 },
            read: { state: "ready", groups: [queued] },
            gates: gates({
              "factory-queued": gate({ backpressure: true, limit }),
            }),
            onAdvance,
          }),
        ),
      );
    const play = (tree: Node[], target: LineRow) =>
      call(tree.find((node) => node.type === FactoryLine)?.props.onPlay, target);
    // Under the limit, play goes straight on.
    play(render(3), ready);
    await settle();
    expect(queue).toHaveBeenCalledOnce();
    expect(render(3).some((node) => node.type === BackpressureDialog)).toBe(false);
    harness().unmount();
    // At the limit, it asks first; Cancel leaves the spec where it is.
    play(render(2), ready);
    let warning = render(2).find((node) => node.type === BackpressureDialog);
    expect(warning?.props).toMatchObject({
      stage: "factory-queued",
      message: "Queued holds 2 of its backpressure limit of 2. Pulling another spec in exceeds it.",
    });
    call(warning?.props.onClose);
    expect(render(2).some((node) => node.type === BackpressureDialog)).toBe(false);
    await settle();
    expect(queue).toHaveBeenCalledOnce();
    // Pull anyway queues it.
    play(render(2), ready);
    warning = render(2).find((node) => node.type === BackpressureDialog);
    call(warning?.props.onPull);
    await settle();
    expect(queue).toHaveBeenCalledTimes(2);
    expect(render(2).some((node) => node.type === BackpressureDialog)).toBe(false);
    // A spec a gate holds goes on with play.
    play(
      render(2),
      row({
        stage: "factory-building",
        advance: { action: { kind: "release", stage: "factory-review" }, label: "Send to review" },
      }),
    );
    await settle();
    expect(onAdvance).toHaveBeenCalledWith({
      databaseEpoch: 3,
      projectId,
      taskId: task.id,
      revision: task.revision,
    });
  });
});
