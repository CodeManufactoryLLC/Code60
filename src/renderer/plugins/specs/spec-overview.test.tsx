import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  FACTORY_DEFAULT_SETTINGS,
  type Factory,
  type FactoryItem,
  type SpecTask,
} from "../../../bridge/index.js";
import { SpecActivity, SpecBuild, SpecPullRequest, SpecTabs } from "./spec-overview.js";
import {
  attentionAnswers,
  defaultSpecTab,
  mergeWords,
  pullRequestStage,
  pullRequestUrl,
  SPEC_TABS,
  shownSpecTab,
  shownSpecTabs,
  specActivity,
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

describe("defaultSpecTab", () => {
  it("opens a spec where its work is now", () => {
    expect(defaultSpecTab(undefined)).toBe("spec");
    expect(defaultSpecTab("spec")).toBe("spec");
    expect(defaultSpecTab("ready")).toBe("spec");
    expect(defaultSpecTab("factory-queued")).toBe("spec");
    expect(defaultSpecTab("factory-building")).toBe("build");
    expect(defaultSpecTab("running")).toBe("build");
    expect(defaultSpecTab("factory-review")).toBe("pull-request");
    expect(defaultSpecTab("factory-deploying")).toBe("pull-request");
    expect(defaultSpecTab("done")).toBe("pull-request");
    expect(defaultSpecTab("factory-attention")).toBe("activity");
  });
});

describe("shownSpecTabs", () => {
  it("shows Spec and Activity always, Build once a workflow builds it, Pull request once one exists", () => {
    expect(shownSpecTabs({ build: false, pullRequest: false })).toEqual(["spec", "activity"]);
    expect(shownSpecTabs({ build: true, pullRequest: false })).toEqual([
      "spec",
      "build",
      "activity",
    ]);
    expect(shownSpecTabs({ build: true, pullRequest: true })).toEqual([...SPEC_TABS]);
  });

  it("falls back to Spec when the chosen tab is not shown", () => {
    const shown = shownSpecTabs({ build: false, pullRequest: false });
    expect(shownSpecTab("activity", shown)).toBe("activity");
    expect(shownSpecTab("build", shown)).toBe("spec");
    expect(shownSpecTab("pull-request", shown)).toBe("spec");
  });
  it("leaves out a pull request with no repository", () => {
    expect(pullRequestUrl(item({ pull: 3 }))).toBeUndefined();
    expect(pullRequestUrl(undefined)).toBeUndefined();
  });
});

describe("pull request words", () => {
  it("says what the Factory does next with the pull request", () => {
    expect(pullRequestStage(item())).toBeUndefined();
    expect(pullRequestStage(item({ stage: "review" }))).toBe("Waiting for the reviewer");
    expect(pullRequestStage(item({ stage: "review", repairing: true }))).toBe(
      "Repairing what the reviewer found",
    );
    expect(pullRequestStage(item({ stage: "merge", merging: true }))).toBe("Merging");
    expect(pullRequestStage(item({ stage: "deploy" }))).toBe(
      "Waiting for the checks on the merge commit",
    );
  });

  it("says who merges, from the Factory's settings", () => {
    expect(mergeWords(undefined)).toBeUndefined();
    expect(mergeWords(factory())).toBe("A person merges it on GitHub.");
    expect(mergeWords(factory({ settings: { ...factory().settings, autoMerge: true } }))).toContain(
      "The Factory merges it",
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
      { label: "Next", value: "Back to Ready, then Add To Factory Queue, builds it again" },
      { label: "Retries used", value: "3 of 3 builds, 2 of 4 reviews" },
    ]);
    expect(attentionAnswers("factory-attention", undefined, undefined)?.at(-1)?.value).toBe("None");
    expect(attentionAnswers("factory-attention", undefined, undefined)?.[0]?.value).toBe(
      "The Factory stopped work on this spec.",
    );
  });
});

describe("spec page parts", () => {
  it("shows a build's workflow, its start and its attempt, with Open workflow", () => {
    expect(
      renderToStaticMarkup(
        <SpecBuild
          workflowId={undefined}
          view={undefined}
          factory={undefined}
          item={undefined}
          plan={null}
        />,
      ),
    ).toContain("No build yet.");
    const html = renderToStaticMarkup(
      <SpecBuild
        workflowId={uuid(5)}
        view={{ state: "ready", value: { status: "Running", ended: false, tasks: new Map() } }}
        factory={factory()}
        item={item({ attempts: 1, startedAt: "2026-12-01T10:00:00.000Z" })}
        plan={<p>plan grid</p>}
        onOpen={() => undefined}
      />,
    );
    expect(html).toContain("Workflow: Running.");
    expect(html).toContain("Build 1 of 3.");
    expect(html).toContain("Open workflow");
    expect(html).toContain("plan grid");
    for (const [view, text] of [
      [{ state: "failed", error: "It may have been deleted." }, "Could not read the workflow."],
      [{ state: "loading" }, "Reading the workflow…"],
    ] as const)
      expect(
        renderToStaticMarkup(
          <SpecBuild
            workflowId={uuid(5)}
            view={view}
            factory={undefined}
            item={undefined}
            plan={null}
          />,
        ),
      ).toContain(text);
  });

  it("shows the pull request, its stage, approval, merge and the last review", () => {
    expect(
      renderToStaticMarkup(
        <SpecPullRequest factory={factory()} item={undefined} openLink={noLink} />,
      ),
    ).toContain("No pull request yet.");
    const open = renderToStaticMarkup(
      <SpecPullRequest
        factory={factory()}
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
    expect(open).toContain("Pull request #4");
    expect(open).toContain("at ccccccc");
    expect(open).toContain("Branch code60/spec-1.");
    expect(open).toContain("Review 2 of 4.");
    expect(open).toContain("Waiting to merge.");
    expect(open).toContain("The reviewer approved ccccccc.");
    expect(open).toContain("A person merges it on GitHub.");
    expect(open).toContain("Add a test for empty reports.");
    const merged = renderToStaticMarkup(
      <SpecPullRequest
        factory={factory()}
        item={item({ pull: 4, repository: "acme/app", mergeCommit: sha("d") })}
        openLink={noLink}
      />,
    );
    expect(merged).toContain("Merged as ddddddd.");
    expect(merged).not.toContain("merges it");
  });

  it("shows why a spec stopped, the Factory's note, and its activity", () => {
    const stopped = renderToStaticMarkup(
      <SpecActivity
        task={task("factory-attention")}
        factory={factory()}
        item={item({ note: "The build failed its checks." })}
      />,
    );
    expect(stopped).toContain('aria-label="Needs attention"');
    expect(stopped).toContain("The build failed its checks.");
    expect(stopped).toContain("No activity yet.");
    const working = renderToStaticMarkup(
      <SpecActivity
        task={task("factory-review")}
        factory={factory()}
        item={item({
          note: "Waiting for checks.",
          sent: [{ kind: "push", outcome: "done", at: "2026-12-01T10:01:00.000Z" }],
        })}
      />,
    );
    expect(working).toContain("<p>Waiting for checks.</p>");
    expect(working).toContain('dateTime="2026-12-01T10:01:00.000Z"');
    expect(working).toContain("Pushed the branch.");
  });

  it("renders only the shown tabs, and only the chosen panel", () => {
    const panels = { spec: "S", build: "B", "pull-request": "PR panel", activity: "A" };
    const html = renderToStaticMarkup(
      <SpecTabs tab="pull-request" shown={SPEC_TABS} onTab={() => undefined} panels={panels} />,
    );
    for (const label of ["Spec", "Build", "Pull request", "Activity"])
      expect(html).toContain(`>${label}<`);
    expect(html).toContain("PR panel");
    expect(html).not.toContain(">B<");
    const draft = renderToStaticMarkup(
      <SpecTabs tab="spec" shown={["spec", "activity"]} onTab={() => undefined} panels={panels} />,
    );
    expect(draft).toContain(">Spec<");
    expect(draft).toContain(">Activity<");
    expect(draft).not.toContain(">Build<");
    expect(draft).not.toContain(">Pull request<");
  });
});
