import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  FACTORY_DEFAULT_SETTINGS,
  FACTORY_LINE_DEFAULTS,
  type Factory,
  type FactoryItem,
  type SpecTask,
} from "../../../bridge/index.js";
import type { TrajectoryPlace, TrajectoryStage } from "../spec-trajectory.js";
import {
  SpecActivity,
  SpecAttention,
  SpecDeploy,
  SpecPullRequest,
  SpecStage,
  SpecTabs,
  SpecWorkflow,
} from "./spec-overview.js";
import {
  attentionAnswers,
  mergeWords,
  nextSpecTab,
  pullRequestStage,
  pullRequestUrl,
  requestedSpecTab,
  shownSpecTab,
  shownSpecTabs,
  specActivity,
  specPull,
  specTabLabel,
} from "./spec-overview-model.js";

const uuid = (n: number) => `01900000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sha = (c: string) => c.repeat(40);

const factory = (over: Partial<Factory> = {}): Factory => ({
  enabled: true,
  revision: 1,
  settings: { ...FACTORY_DEFAULT_SETTINGS, maxAttempts: 3, maxReviews: 4, autoMerge: false },
  items: [],
  ...over,
});
const item = (over: Partial<FactoryItem> = {}): FactoryItem => ({
  taskId: uuid(1),
  specId: uuid(2),
  ...over,
});
const task = (status: SpecTask["status"]): SpecTask => ({
  id: uuid(1),
  specId: uuid(2),
  status,
  revision: 1,
  factoryOn: true,
});
const noLink = vi.fn(async () => true);
const at = (stage: TrajectoryStage, over: Partial<TrajectoryPlace> = {}): TrajectoryPlace => ({
  stage,
  stalled: false,
  byHand: false,
  ...over,
});
const STAGES = [
  "intent",
  "requirements",
  "design",
  "plan",
  "ready",
  "factory-queued",
  "factory-building",
  "factory-review",
  "factory-deploying",
  "done",
] as const;

describe("shownSpecTabs", () => {
  it("shows a tab per stage in line order, then Activity, and Context where it can be changed", () => {
    expect(shownSpecTabs({ context: false })).toEqual([...STAGES, "activity"]);
    expect(shownSpecTabs({ context: true })).toEqual([...STAGES, "activity", "context"]);
  });

  it("names a stage's tab with its number and the others plainly", () => {
    expect(specTabLabel("intent")).toBe("1 Intent");
    expect(specTabLabel("factory-review")).toBe("8 In review");
    expect(specTabLabel("done")).toBe("10 Done");
    expect(specTabLabel("activity")).toBe("Activity");
    expect(specTabLabel("context")).toBe("Context");
  });

  it("opens on the stage the spec is in unless a shown tab was chosen", () => {
    const shown = shownSpecTabs({ context: false });
    expect(shownSpecTab(undefined, shown, at("design"))).toBe("design");
    expect(shownSpecTab("activity", shown, at("design"))).toBe("activity");
    expect(shownSpecTab("done", shown, at("design"))).toBe("done");
    expect(shownSpecTab("context", shown, at("factory-review"))).toBe("factory-review");
  });

  it("shows a workflow link's spec on Building, where its workflow is", () => {
    expect(requestedSpecTab("workflow")).toBe("factory-building");
    expect(requestedSpecTab("plan")).toBe("plan");
  });

  it("moves between tabs with the arrow keys, Home and End", () => {
    const shown = shownSpecTabs({ context: true });
    expect(nextSpecTab(shown, "intent", "ArrowDown")).toBe("requirements");
    expect(nextSpecTab(shown, "requirements", "ArrowUp")).toBe("intent");
    expect(nextSpecTab(shown, "done", "ArrowDown")).toBe("activity");
    expect(nextSpecTab(shown, "design", "Home")).toBe("intent");
    expect(nextSpecTab(shown, "design", "End")).toBe("context");
    // Nothing past either end, on the tab already shown, or for any other key.
    expect(nextSpecTab(shown, "intent", "ArrowUp")).toBeUndefined();
    expect(nextSpecTab(shown, "context", "ArrowDown")).toBeUndefined();
    expect(nextSpecTab(shown, "intent", "Home")).toBeUndefined();
    expect(nextSpecTab(shown, "design", "Enter")).toBeUndefined();
  });

  it("leaves out a pull request with no repository", () => {
    expect(pullRequestUrl(item({ pull: 3 }))).toBeUndefined();
    expect(pullRequestUrl(undefined)).toBeUndefined();
  });

  it("gives a spec's pull request its number, link and GitHub state", () => {
    expect(specPull(undefined)).toBeUndefined();
    expect(specPull(item({ pull: 3 }))).toBeUndefined();
    const url = "https://github.com/acme/app/pull/3";
    // An item the Factory has not read from GitHub yet counts as open.
    expect(specPull(item({ pull: 3, repository: "acme/app" }))).toEqual({
      number: 3,
      url,
      state: "open",
    });
    expect(specPull(item({ pull: 3, repository: "acme/app", pullState: "closed" }))?.state).toBe(
      "closed",
    );
    expect(specPull(item({ pull: 3, repository: "acme/app", pullState: "merged" }))?.state).toBe(
      "merged",
    );
    // A merge commit means merged, whatever the last read said.
    expect(
      specPull(item({ pull: 3, repository: "acme/app", pullState: "open", mergeCommit: sha("d") }))
        ?.state,
    ).toBe("merged");
  });
});

describe("pull request words", () => {
  it("says what the Factory does next with the pull request", () => {
    expect(pullRequestStage(item())).toBeUndefined();
    expect(pullRequestStage(item({ stage: "review" }))).toBe("In review");
    expect(pullRequestStage(item({ stage: "review", repairing: true }))).toBe("Repairing");
    expect(pullRequestStage(item({ stage: "merge", merging: true }))).toBe("Merging");
    expect(pullRequestStage(item({ stage: "deploy" }))).toBe("Checking the merge");
  });

  it("says who merges, from Deploying's gate on the line", () => {
    const deploying = FACTORY_LINE_DEFAULTS["factory-deploying"];
    expect(mergeWords(undefined)).toBeUndefined();
    expect(mergeWords(deploying)).toBe("Merges when you press Merge");
    expect(mergeWords({ ...deploying, control: "system" })).toBe("Merges automatically");
    // A spec the gate holds waits for play, even before the gates are read.
    expect(mergeWords(undefined, item({ heldFor: "factory-deploying" }))).toBe(
      "Waiting for you to press Merge",
    );
  });
});

describe("specActivity", () => {
  it("lists the build and what was sent to GitHub, newest first", () => {
    const entries = specActivity(
      item({
        startedAt: "2026-12-01T10:00:00.000Z",
        attempts: 2,
        sent: [
          { kind: "push", commit: sha("b"), outcome: "done", at: "2026-12-01T10:30:00.000Z" },
          {
            kind: "pull-request",
            number: 9,
            outcome: "done",
            at: "2026-12-01T10:31:00.000Z",
          },
          { kind: "comment", outcome: "failed", at: "2026-12-01T10:40:00.000Z" },
          { kind: "merge", outcome: "unknown", at: "2026-12-01T10:50:00.000Z" },
        ],
      }),
    );
    expect(entries.map((entry) => entry.text)).toEqual([
      "Asked GitHub to merge the pull request: no answer came back.",
      "Posted the review on the pull request: failed.",
      "Opened pull request #9.",
      "Pushed bbbbbbb.",
      "Started build 2.",
    ]);
    expect(entries.map((entry) => entry.failed)).toEqual([true, true, false, false, false]);
  });

  it("words a push and a pull request without their details", () => {
    expect(
      specActivity(
        item({
          startedAt: "2026-12-01T10:00:00.000Z",
          sent: [
            { kind: "push", outcome: "done", at: "2026-12-01T10:01:00.000Z" },
            { kind: "pull-request", outcome: "done", at: "2026-12-01T10:02:00.000Z" },
          ],
        }),
      ).map((entry) => entry.text),
    ).toEqual(["Opened a pull request.", "Pushed the branch.", "Started a build."]);
    expect(specActivity(undefined)).toEqual([]);
  });

  it("words the stage labels the Factory set or took off (SEC-4.5.16)", () => {
    expect(
      specActivity(
        item({
          sent: [
            {
              kind: "label",
              number: 5,
              label: "code60:building",
              outcome: "failed",
              at: "2026-12-01T10:01:00.000Z",
            },
            {
              kind: "label",
              label: "code60:building",
              outcome: "done",
              at: "2026-12-01T10:03:00.000Z",
            },
            { kind: "label", number: 12, outcome: "unknown", at: "2026-12-01T10:05:00.000Z" },
          ],
        }),
      ).map((entry) => entry.text),
    ).toEqual([
      "Removed the stage labels from #12: no answer came back.",
      "Set the stage label code60:building.",
      "Set the stage label code60:building on #5: failed.",
    ]);
  });
});

describe("attentionAnswers", () => {
  it("answers only for a spec in Needs attention", () => {
    expect(attentionAnswers("factory-review", item(), factory())).toBeUndefined();
  });

  it("gives the Factory's note and the retries used of their limits", () => {
    const answers = attentionAnswers(
      "factory-attention",
      item({ note: "The build failed its checks.", attempts: 3, reviews: 2 }),
      factory(),
    );
    expect(answers).toEqual([
      { label: "Detected", value: "The build failed its checks." },
      { label: "Escalated to", value: "You" },
      { label: "Handled", value: "Not yet" },
      {
        label: "Next",
        value: "Play continues from where it stopped. Back to Ready, in Actions, builds it again.",
      },
      { label: "Retries used", value: "3 of 3 builds, 2 of 4 reviews" },
    ]);
    expect(attentionAnswers("factory-attention", undefined, undefined)?.at(-1)?.value).toBe("None");
    expect(attentionAnswers("factory-attention", undefined, undefined)?.[0]?.value).toBe(
      "The Factory stopped work on this spec.",
    );
  });
});

describe("spec page parts", () => {
  it("shows the build's start and attempt over the workflow's full view", () => {
    expect(
      renderToStaticMarkup(<SpecWorkflow factory={undefined} item={undefined} view={undefined} />),
    ).toBe("");
    const html = renderToStaticMarkup(
      <SpecWorkflow
        factory={factory()}
        item={item({ attempts: 1, startedAt: "2026-12-01T10:00:00.000Z" })}
        view={<p>workflow view</p>}
      />,
    );
    expect(html).toContain("Build 1 of 3");
    expect(html).toContain("Started ");
    expect(html).toContain("workflow view");
    expect(html).not.toContain("Open workflow");
    // A workflow started outside the Factory shows its view alone.
    expect(
      renderToStaticMarkup(
        <SpecWorkflow factory={undefined} item={undefined} view={<p>workflow view</p>} />,
      ),
    ).not.toContain("spec-workflow-facts");
  });

  it("shows the pull request, its stage, approval, merge and the last review", () => {
    expect(
      renderToStaticMarkup(
        <SpecPullRequest factory={factory()} item={undefined} openLink={noLink} />,
      ),
    ).toBe("");
    const open = renderToStaticMarkup(
      <SpecPullRequest
        factory={factory()}
        deploying={FACTORY_LINE_DEFAULTS["factory-deploying"]}
        item={item({
          pull: 4,
          repository: "acme/app",
          commit: sha("c"),
          stage: "merge",
          headBranch: "code60/spec-1",
          reviews: 2,
          approvedCommit: sha("c"),
          findings: "Add a test for empty reports.",
        })}
        openLink={noLink}
      />,
    );
    expect(open).toContain(">#4<");
    expect(open).toContain('data-state="open"');
    expect(open).toContain('aria-label="Open pull request"');
    expect(open).toContain("at ccccccc");
    expect(open).toContain("Branch code60/spec-1");
    expect(open).toContain("Review 2 of 4");
    expect(open).toContain("Waiting to merge");
    expect(open).toContain("Approved ccccccc");
    expect(open).toContain("Merges when you press Merge");
    expect(open).toContain("Add a test for empty reports.");
    const merged = renderToStaticMarkup(
      <SpecPullRequest
        factory={factory()}
        item={item({ pull: 4, repository: "acme/app", mergeCommit: sha("d") })}
        openLink={noLink}
      />,
    );
    expect(merged).toContain("Merged ddddddd");
    expect(merged).toContain('aria-label="Merged pull request"');
    expect(merged).not.toContain("Merges when you press Merge");
    const closed = renderToStaticMarkup(
      <SpecPullRequest
        factory={factory()}
        item={item({ pull: 4, repository: "acme/app", pullState: "closed" })}
        openLink={noLink}
      />,
    );
    expect(closed).toContain('data-state="closed"');
    expect(closed).toContain('aria-label="Closed pull request"');
  });

  it("shows the merge on Deploying and Done: the approved commit, then the merge", () => {
    expect(
      renderToStaticMarkup(<SpecDeploy factory={factory()} item={undefined} openLink={noLink} />),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        <SpecDeploy factory={factory()} item={item({ pull: 4 })} openLink={noLink} />,
      ),
    ).toBe("");
    const waiting = renderToStaticMarkup(
      <SpecDeploy
        factory={factory()}
        deploying={FACTORY_LINE_DEFAULTS["factory-deploying"]}
        item={item({ pull: 4, repository: "acme/app", stage: "merge", approvedCommit: sha("c") })}
        openLink={noLink}
      />,
    );
    expect(waiting).toContain(">#4<");
    expect(waiting).toContain('data-state="open"');
    expect(waiting).toContain("in acme/app");
    expect(waiting).toContain("Approved ccccccc");
    expect(waiting).toContain("Waiting to merge");
    expect(waiting).toContain("Merges when you press Merge");
    const merged = renderToStaticMarkup(
      <SpecDeploy
        factory={factory()}
        item={item({ pull: 4, repository: "acme/app", stage: "deploy", mergeCommit: sha("d") })}
        openLink={noLink}
      />,
    );
    expect(merged).toContain("Merged ddddddd");
    expect(merged).not.toContain("Merges when you press Merge");
    expect(merged).not.toContain("Checking the merge");
    expect(merged).toContain('data-state="merged"');
  });

  it("says why a spec stopped on the stage where it stopped, and nothing for any other spec", () => {
    const stopped = renderToStaticMarkup(
      <SpecAttention
        task={task("factory-attention")}
        factory={factory()}
        item={item({ note: "The build failed its checks.", detail: "exit 1" })}
      />,
    );
    expect(stopped).toContain('aria-label="Needs attention"');
    expect(stopped).toContain("The build failed its checks.");
    expect(stopped).toContain("exit 1");
    expect(stopped).toContain("Play continues from where it stopped.");
    expect(
      renderToStaticMarkup(
        <SpecAttention task={task("factory-review")} factory={factory()} item={item()} />,
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(<SpecAttention task={undefined} factory={undefined} item={undefined} />),
    ).toBe("");
  });

  it("shows the Factory's note and its activity, leaving why a spec stopped to its stage", () => {
    const stopped = renderToStaticMarkup(
      <SpecActivity
        task={task("factory-attention")}
        item={item({ note: "The build failed its checks." })}
      />,
    );
    expect(stopped).not.toContain('aria-label="Needs attention"');
    expect(stopped).not.toContain("The build failed its checks.");
    expect(stopped).toContain("Nothing yet.");
    const working = renderToStaticMarkup(
      <SpecActivity
        task={task("factory-review")}
        item={item({
          note: "Waiting for checks.",
          detail: "3 checks pending",
          sent: [{ kind: "push", outcome: "done", at: "2026-12-01T10:01:00.000Z" }],
        })}
      />,
    );
    expect(working).toContain("<p>Waiting for checks.</p>");
    expect(working).toContain("3 checks pending");
    expect(working).toContain('dateTime="2026-12-01T10:01:00.000Z"');
    expect(working).toContain("Pushed the branch.");
    expect(working).not.toContain("Nothing yet.");
    expect(renderToStaticMarkup(<SpecActivity task={undefined} item={undefined} />)).toContain(
      "Nothing yet.",
    );
  });

  it("heads a stage with its name, how it stands for the spec and what happens in it", () => {
    const stage = (shown: TrajectoryStage, place: TrajectoryPlace) =>
      renderToStaticMarkup(
        <SpecStage stage={shown} place={place} actions={<button type="button">Edit</button>}>
          <p>content</p>
        </SpecStage>,
      );
    const ahead = stage("factory-review", at("requirements"));
    expect(ahead).toContain('<h2 id="spec-stage-factory-review">In review</h2>');
    expect(ahead).toContain('data-standing="ahead"');
    expect(ahead).toContain("Not reached yet: this spec is at 2 Requirements.");
    expect(ahead).toContain("a reviewer reads it");
    expect(ahead).toContain(">Edit<");
    expect(ahead).toContain("<p>content</p>");
    expect(stage("intent", at("requirements"))).toContain("Finished.");
    expect(stage("requirements", at("requirements"))).toContain("This spec is here.");
    expect(stage("factory-building", at("factory-building", { byHand: true }))).toContain(
      "This spec is here, run by hand.",
    );
    const stalled = stage("factory-building", at("factory-building", { stalled: true }));
    expect(stalled).toContain('data-standing="stalled"');
    expect(stalled).toContain("Needs attention: the work stopped here.");
    expect(stage("done", at("done"))).toContain("Finished.");
  });

  it("lists the stages as numbered tabs down the left, marked by how they stand, over one panel", () => {
    const html = renderToStaticMarkup(
      <SpecTabs
        tab="design"
        shown={shownSpecTabs({ context: true })}
        place={at("design")}
        onTab={() => undefined}
      >
        <p>Design panel</p>
      </SpecTabs>,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-orientation="vertical"');
    // Every stage is a tab, numbered from the top in line order.
    const ids = [...html.matchAll(/<button[^>]*id="spec-tab-([a-z-]+)"/g)].map((match) => match[1]);
    expect(ids).toEqual([...STAGES, "activity", "context"]);
    const numbers = [...html.matchAll(/spec-trajectory-number">(\d+)</g)].map((match) => match[1]);
    expect(numbers).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    const tab = (id: string) =>
      html.match(new RegExp(`<button[^>]*id="spec-tab-${id}"[^>]*>`))?.[0];
    expect(tab("intent")).toContain('data-standing="done"');
    expect(tab("design")).toContain('data-standing="current"');
    expect(tab("design")).toContain('aria-selected="true"');
    expect(tab("design")).toContain('tabindex="0"');
    expect(tab("plan")).toContain('data-standing="ahead"');
    expect(tab("plan")).toContain('aria-selected="false"');
    expect(tab("plan")).toContain('tabindex="-1"');
    // A stage ahead still opens: it is a plain button, never disabled.
    expect(html).not.toContain("disabled");
    expect(html).toContain(", Not reached yet: this spec is at 3 Design<");
    expect(tab("activity")).not.toContain("data-standing");
    expect(html).toContain('class="spec-trajectory-rule"');
    expect(html).toContain('aria-labelledby="spec-tab-design"');
    expect(html).toContain("<p>Design panel</p>");
  });

  it("marks the stage where a spec stopped, and leaves out Context where it cannot change", () => {
    const html = renderToStaticMarkup(
      <SpecTabs
        tab="activity"
        shown={shownSpecTabs({ context: false })}
        place={at("factory-review", { stalled: true })}
        onTab={() => undefined}
      >
        <p>Activity panel</p>
      </SpecTabs>,
    );
    expect(html).toMatch(/id="spec-tab-factory-review"[^>]*data-standing="stalled"/);
    expect(html).toContain(", Needs attention: the work stopped here<");
    expect(html).not.toContain("spec-tab-context");
    expect(html).toMatch(
      /id="spec-tab-activity"[^>]*aria-selected="true"|aria-selected="true"[^>]*id="spec-tab-activity"/,
    );
  });
});
