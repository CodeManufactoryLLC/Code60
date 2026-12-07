import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Spec, SpecSteps } from "../../../bridge/index.js";
import {
  movedStep,
  needsText,
  openingStep,
  planGrid,
  specProgress,
  stepNote,
  trackerSteps,
} from "./specs-model.js";
import { SpecView } from "./specs-page.js";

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
          lane: "Contracts",
          requirementIds: [],
          needs: [],
          details: "",
        },
        { id: "T2", title: "Port", lane: "Platform", requirementIds: [], needs: [], details: "" },
      ],
    },
    {
      name: "Build",
      tasks: [
        { id: "T3", title: "Store", lane: "Core", requirementIds: [], needs: ["T1"], details: "" },
        {
          id: "T4",
          title: "Open run",
          lane: "Platform",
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

  it("says what waits on the person or the chat", () => {
    expect(specProgress(steps("approved", "draft"))).toBe(
      "1 of 4 steps approved. Requirements needs your review.",
    );
    expect(specProgress(steps("approved", "empty"))).toBe(
      "1 of 4 steps approved. Waiting for the chat to write requirements.",
    );
    expect(specProgress(steps("approved", "approved", "approved", "approved"))).toBe(
      "4 of 4 steps approved.",
    );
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

  it("lays out lanes in order of first use against stages", () => {
    const grid = planGrid(plan);
    expect(grid.lanes).toEqual(["Contracts", "Platform", "Core"]);
    expect(grid.stages).toEqual([
      { name: "Foundations", count: 2 },
      { name: "Build", count: 2 },
    ]);
    expect(grid.cells.map((lane) => lane.map((cell) => cell.map((task) => task.id)))).toEqual([
      [["T1"], []],
      [["T2"], ["T4"]],
      [[], ["T3"]],
    ]);
    expect(needsText(plan.stages[0]?.tasks[0] as never)).toBe("Can start at once");
    expect(needsText(plan.stages[1]?.tasks[0] as never)).toBe("Needs T1");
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
  it("opens on the step that needs review, with Approve and its design", () => {
    const html = render(spec);
    expect(html).toContain('<h2 class="specs-title">Inbox and desktop alerts</h2>');
    expect(html).toContain("2 of 4 steps approved. Design needs your review.");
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

  it("shows the plan as lanes against stages", () => {
    const html = render({
      ...spec,
      plan,
      steps: steps("approved", "approved", "approved", "draft"),
    });
    expect(html).toContain("Stage 1: Foundations");
    expect(html).toContain("Stage 2: Build");
    expect(html).toContain("2 at once");
    expect([...html.matchAll(/<th scope="row"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual([
      "Contracts",
      "Platform",
      "Core",
    ]);
    expect(html).toContain("Needs T2");
  });
});
