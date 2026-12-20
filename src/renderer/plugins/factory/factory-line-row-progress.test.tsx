import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FactorySettings, SpecSteps } from "../../../bridge/index.js";
import { TRAJECTORY } from "../spec-trajectory.js";
import type { LineGroup, LineRow } from "./factory-line.js";
import { FactoryLineFlow, FactoryLineStage } from "./factory-line-view.js";

/** Opens no web link: these tests do not follow a pull request to GitHub. */
const noLink = async () => true;

const approved: SpecSteps = {
  intent: { status: "approved" },
  requirements: { status: "approved" },
  design: { status: "approved" },
  plan: { status: "approved" },
};
const settings = { maxAttempts: 3, maxMinutes: 100, everyMinutes: 15 } as FactorySettings;

function row(specId: string, extra: Partial<LineRow>): LineRow {
  return {
    projectId: "p1",
    project: "One",
    specId,
    title: `Spec ${specId}`,
    updatedAt: "2026-12-16T00:00:00.000Z",
    task: { id: specId, position: 0, status: "spec" } as LineRow["task"],
    ...extra,
  };
}

const noop = () => undefined;

describe("the pie on each spec's card", () => {
  const draw = (group: LineGroup, onPlay?: () => void) =>
    renderToStaticMarkup(
      <FactoryLineStage
        group={group}
        openLink={noLink}
        onOpenSpec={noop}
        onPlay={onPlay}
        progress={{}}
      />,
    );

  it("shows the build slot wait immediately before the donut until the repair starts", () => {
    const renderRepair = (repairing: boolean) =>
      draw(
        {
          stage: "factory-review",
          name: "In review",
          rows: [
            row("a", {
              stage: "factory-review",
              settings: { ...settings, maxReviews: 3 },
              advance: { label: "In review" },
              item: {
                stage: "repair",
                reviews: 1,
                repairing,
                note: "Waiting for open Build Slots.",
              } as LineRow["item"],
            }),
          ],
        },
        noop,
      );
    const waiting = renderRepair(false);
    expect(waiting).toContain('title="Waiting for open Build Slots."');
    expect(waiting).toContain('aria-label="Waiting for open Build Slots."');
    expect(waiting).toContain("factory-line-donut");
    expect(waiting.indexOf("factory-line-blocked")).toBeLessThan(
      waiting.indexOf("factory-line-donut"),
    );
    expect(waiting).toContain('data-state="held"');
    expect(waiting).not.toContain("Repairing");
    const running = renderRepair(true);
    expect(running).not.toContain("factory-line-blocked");
    expect(running).toContain('data-state="working"');
    expect(running).not.toContain("Repairing");
  });

  it("turns a Ready spec's full pie into play, which queues it", () => {
    const html = draw(
      {
        stage: "ready",
        name: "Ready",
        rows: [
          row("a", {
            stage: "ready",
            steps: approved,
            advance: { action: { kind: "queue" }, label: "Add to Factory queue" },
          }),
        ],
      },
      noop,
    );
    expect(html).toContain('aria-label="Add to Factory queue: Spec a"');
    expect(html).toContain("data-full");
    expect(html).not.toMatch(/<button[^>]*class="factory-line-play"[^>]*disabled/);
  });

  it("offers a Plan spec's step to write in the pie, and approval only once all four are written", () => {
    const writing = draw(
      {
        stage: "intent",
        name: "Plan",
        rows: [
          row("p", {
            stage: "intent",
            steps: { ...approved, requirements: { status: "empty" } },
            advance: {
              action: { kind: "write", step: "requirements" },
              label: "Write requirements",
            },
          }),
        ],
      },
      noop,
    );
    expect(writing).toContain("factory-line-play-work");
    expect(writing).toContain('aria-label="Write requirements: Spec p"');
    expect(writing).toContain('aria-description="Draft: 1 of 2 done"');
    expect(writing.match(/data-state="done"/g)).toHaveLength(1);
    // No words go with a draft's pie, so nothing is drawn under its title.
    expect(writing).not.toContain("factory-line-row-progress");
  });

  it("shows play as before on a line that passes no conditions", () => {
    const group: LineGroup = {
      stage: "ready",
      name: "Ready",
      rows: [
        row("a", {
          stage: "ready",
          advance: { action: { kind: "queue" }, label: "Add to Factory queue" },
        }),
      ],
    };
    const bare = renderToStaticMarkup(
      <FactoryLineStage group={group} openLink={noLink} onOpenSpec={noop} onPlay={noop} />,
    );
    expect(bare).not.toContain("factory-line-row-progress");
    expect(bare).not.toMatch(/<button[^>]*class="factory-line-play"[^>]*disabled/);
  });

  it("keeps the pull request link and donut without a build caption", () => {
    const url = "https://github.com/example/project/pull/42";
    const html = draw(
      {
        stage: "factory-building",
        name: "Building",
        rows: [
          row("b", {
            stage: "factory-building",
            item: { startedAt: "2026-12-16T00:00:00.000Z" } as LineRow["item"],
            settings,
            pull: { number: 42, state: "open", url },
            advance: { label: "The Factory is building it" },
          }),
        ],
      },
      noop,
    );
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain("Pull request #42, open, opens GitHub in your browser");
    expect(html).toContain("factory-line-donut");
    expect(html).not.toContain("Attempt 1 of 3");
    expect(html).not.toContain("factory-line-row-progress");
    expect(html).not.toContain("data-warn");
  });

  it("keeps the waiting badge without the review caption", () => {
    const html = draw({
      stage: "factory-review",
      name: "In review",
      rows: [
        row("c", {
          stage: "factory-review",
          settings: { ...settings, maxReviews: 3 },
          item: { stage: "repair", reviews: 1, asked: true } as LineRow["item"],
        }),
      ],
    });
    expect(html).toContain("Waiting on its Work Owner");
    expect(html).not.toContain("Round 1 of up to 3");
  });

  it("draws no pie for a spec in Done", () => {
    const html = draw(
      {
        stage: "done",
        name: "Done",
        rows: [row("d", { stage: "done", advance: { label: "Done" }, item: {} as never })],
      },
      noop,
    );
    expect(html).not.toContain("factory-line-wedge");
    expect(html).toMatch(/class="factory-line-play"[^>]*data-full=""[^>]*disabled=""/);
  });
});

describe("the line's heading", () => {
  it("shows the Draft count, without Ready's specs, beside the Intent card's name", () => {
    const groups: LineGroup[] = TRAJECTORY.map(({ id, name }) => ({
      stage: id,
      name,
      rows:
        id === "ready"
          ? [row("r", { stage: "ready", steps: approved })]
          : id === "intent"
            ? [row("d", { stage: "intent" }), row("p", { stage: "intent", steps: approved })]
            : [],
    }));
    const html = renderToStaticMarkup(
      <FactoryLineFlow groups={groups} openLink={noLink} onOpenSpec={noop} onNew={noop} />,
    );
    const count = '<span class="factory-line-draft-count">1 of 2 approved</span>';
    expect(html.split("factory-line-draft-count")).toHaveLength(2);
    // In Intent's heading, right after the stage's own count.
    const heading = html.slice(html.indexOf("<h2>"), html.indexOf("</h2>"));
    expect(heading).toContain("Draft");
    expect(heading).toMatch(new RegExp(`factory-line-count"[^>]*>[^<]*</span> ${count}$`));
  });
});
