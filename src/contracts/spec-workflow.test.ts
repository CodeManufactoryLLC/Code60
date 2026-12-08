import { describe, expect, it } from "vitest";
import {
  parseValue,
  type Spec,
  specPlanRunProblems,
  specPlanWorkflow,
  specSchema,
  workflowDraftSchema,
} from "./index.js";

const approved = { status: "approved", approvedAt: "2026-12-08T10:00:00.000Z" } as const;
const task = (id: string, lane: string, needs: string[] = [], requirementIds: string[] = []) => ({
  id,
  title: `Do ${id}`,
  lane,
  needs,
  requirementIds,
  details: `Details of ${id}.`,
});
const spec = (change: Partial<Spec> = {}): Spec =>
  parseValue(specSchema, {
    id: "6f1f7a52-7d0c-4f0e-9a43-0b6f5a2b9f11",
    title: "CSV export",
    intent: "Let people export rows.",
    requirements: [
      {
        id: "REQ-1",
        title: "Export",
        section: "Export",
        text: "When asked, the app shall write a CSV file.",
      },
      {
        id: "REQ-2",
        title: "Flag",
        section: "Export",
        text: "Where --out is given, the app shall write there.",
      },
    ],
    design: {
      summary: "One module writes the file.",
      sections: [
        { title: "Writer", requirementIds: ["REQ-1"], body: "Stream rows to disk." },
        { title: "Flags", requirementIds: ["REQ-2"], body: "Parse --out." },
      ],
    },
    plan: {
      stages: [
        { name: "Foundations", tasks: [task("T1", "Lane A", [], ["REQ-1"]), task("T2", "Lane B")] },
        { name: "Wiring", tasks: [task("T3", "Lane A", ["T1", "T2"], ["REQ-1", "REQ-2"])] },
      ],
    },
    steps: { intent: approved, requirements: approved, design: approved, plan: approved },
    revision: 9,
    createdAt: "2026-12-08T09:00:00.000Z",
    updatedAt: "2026-12-08T10:00:00.000Z",
    ...change,
  });

describe("running a spec's plan (KB-ARCH-017 section 2.8)", () => {
  it("turns an approved plan into workflow tasks in stages and lanes", () => {
    const workflow = specPlanWorkflow(spec());
    expect(workflow.name).toBe("CSV export");
    expect(
      workflow.tasks.map(({ id, stage, lane, needs, name }) => ({ id, stage, lane, needs, name })),
    ).toEqual([
      { id: "T1", stage: 1, lane: "Lane A", needs: [], name: "T1: Do T1" },
      { id: "T2", stage: 1, lane: "Lane B", needs: [], name: "T2: Do T2" },
      { id: "T3", stage: 2, lane: "Lane A", needs: ["T1", "T2"], name: "T3: Do T3" },
    ]);
    // The workflow wizard accepts it as it is.
    parseValue(workflowDraftSchema, {
      ...workflow,
      repositoryToken: "22222222-2222-4222-8222-222222222222",
      repairs: 2,
      retries: 2,
      autoApprove: true,
    });
  });

  it("gives each task its details, its requirements and the design that names them", () => {
    const [first, second, third] = specPlanWorkflow(spec()).tasks;
    expect(first?.instructions).toBe(
      [
        "Details of T1.",
        "Requirements this task covers:\n- REQ-1 (Export): When asked, the app shall write a CSV file.",
        "Design summary:\nOne module writes the file.",
        "Design: Writer\nStream rows to disk.",
      ].join("\n\n"),
    );
    expect(third?.instructions).toContain("Design: Writer");
    expect(third?.instructions).toContain("Design: Flags");
    expect(second?.instructions).toBe(
      "Details of T2.\n\nDesign summary:\nOne module writes the file.",
    );
  });

  it("derives what the verifier checks from the EARS requirements", () => {
    const [first, second, third] = specPlanWorkflow(spec()).tasks;
    expect(first?.verify).toBe(
      "Each of these requirements holds for the work of this task:\n- REQ-1: When asked, the app shall write a CSV file.",
    );
    expect(third?.verify).toContain("- REQ-2: Where --out is given, the app shall write there.");
    expect(second?.verify).toBe(
      'The work described for "Do T2" is done as its instructions say, and it changes nothing beyond them.',
    );
    expect(first?.checks).toEqual([]);
  });

  it("leaves a retired requirement out of a task's instructions and criteria", () => {
    const base = spec();
    const retired = spec({
      requirements: base.requirements.map((each) =>
        each.id === "REQ-2" ? { ...each, state: "retired" as const } : each,
      ),
    });
    const third = specPlanWorkflow(retired).tasks[2];
    expect(third?.instructions).not.toContain("REQ-2 (Flag)");
    expect(third?.verify).toBe(
      "Each of these requirements holds for the work of this task:\n- REQ-1: When asked, the app shall write a CSV file.",
    );
  });

  it("keeps long design text within the workflow's limits", () => {
    const long = spec();
    const body = "x".repeat(20_000);
    const sections = Array.from({ length: 12 }, (_, index) => ({
      title: `Part ${index}`,
      requirementIds: ["REQ-1"],
      body,
    }));
    const workflow = specPlanWorkflow({ ...long, design: { summary: body, sections } });
    const instructions = workflow.tasks[0]?.instructions ?? "";
    expect(instructions.length).toBeLessThanOrEqual(60_000);
    expect(instructions).toContain("[Shortened. The full text is in the spec.]");
  });

  it("uses the title for a task without details", () => {
    const base = spec();
    const stages = [{ name: "Only", tasks: [{ ...task("T1", "Lane A"), details: " " }] }];
    expect(specPlanWorkflow({ ...base, plan: { stages } }).tasks[0]?.instructions).toMatch(
      /^Do T1\n/,
    );
  });

  it("says why a plan cannot run yet", () => {
    const base = spec();
    expect(specPlanRunProblems(base)).toEqual([]);
    const draft = {
      ...base.steps,
      design: { status: "draft" as const, outdated: true as const },
      plan: { status: "draft" as const },
    };
    expect(specPlanRunProblems({ ...base, steps: draft })).toEqual([
      "Approve every step first. Not approved: Design, Plan.",
    ]);
    expect(() => specPlanWorkflow({ ...base, steps: draft })).toThrow("Approve every step first");
    expect(specPlanRunProblems({ ...base, plan: null })).toEqual(["This spec has no plan."]);
    const crowded = [{ name: "One", tasks: [task("T1", "Lane A"), task("T2", "Lane A")] }];
    expect(specPlanRunProblems({ ...base, plan: { stages: crowded } })).toEqual([
      'T1 and T2 are both in Lane A in the stage "One". Tasks in one stage run at the same time, each in its own lane. Ask the chat to move one of them to another lane or stage.',
    ]);
  });
});
