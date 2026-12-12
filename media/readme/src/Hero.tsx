// The README hero video: a title card, one scene for each of Code60's main points, and an end card.
// Scene timing comes from the capture's marks, so a fresh capture lines up without edits.
import type { ReactNode } from "react";
import { Sequence } from "remotion";
import { Backdrop } from "./components/Backdrop";
import { Callout } from "./components/Callout";
import { Card } from "./components/Card";
import { Legend } from "./components/Legend";
import { Shot } from "./components/Shot";
import { CROSSFADE } from "./layout";
import { box, crop, mark, pad, type Timeline, union } from "./timeline";

export const FPS = 30;

type Scene = { id: string; seconds: number; render: () => ReactNode };

/**
 * How much longer every hold lasts than the times written below: scene lengths, callout cues and
 * camera pans all stretch by it. Motion (the camera settling, springs, fades) keeps its own speed in
 * frames, so a slower pace reads calmer rather than in slow motion.
 */
const PACE = 1.7;

const s = (seconds: number) => Math.round(seconds * PACE * FPS);

export function scenes(timeline: Timeline): Scene[] {
  const t = (name: string) => mark(timeline, name).t;
  const shot = { timeline };
  const still = (name: string) => timeline.stills[name]?.frame ?? `stills/${name}.png`;
  // Plays a stretch of the clip over the scene's length, so held moments read slowly.
  const span = (from: number, to: number, seconds: number) => ({
    video: from,
    rate: (to - from) / (seconds * PACE),
  });

  const board = box(timeline, "factory", "board");
  const review = box(timeline, "factory", "review");
  // The Building column's card sits one column left of the In review card; columns are 240 px apart.
  const building = { ...review, x: review.x - 240 };
  const agent = box(timeline, "providers-page", "agent");
  const key = box(timeline, "providers-page", "key");
  // The dialog's box is the whole overlay; its panel starts 96 px lower and is 512 px tall.
  const dialogBox = box(timeline, "providers", "dialog");
  const dialog = { ...dialogBox, y: dialogBox.y + 96, height: 512 };
  const repair = box(timeline, "workflow-repair", "tasks");
  const activity = box(timeline, "workflow-repair", "activity");
  // The task list opens with a 13 px header; the repairing task is the 64 px row under it.
  const repairRow = crop(repair, { y: repair.y + 13, height: 64 });
  const progress = { x: 96, y: 298, width: 280, height: 284 };
  const workflowView = { x: 96, y: 120, width: 736, height: 600 };
  // The rows run the sidebar's full width; inset them so the ring stays inside the sidebar.
  const workerRows = box(timeline, "workers", "workers");
  const workers = { ...workerRows, x: workerRows.x + 6, width: workerRows.width - 12 };
  const requirements = box(timeline, "spec-requirements", "requirements");
  const specPlan = box(timeline, "spec-plan", "plan");
  const script = box(timeline, "code-mode", "script");
  const calls = box(timeline, "code-mode", "calls");
  // The calls box spans the whole row, but the script's text ends about 420 px in; the ring also
  // takes in the script's icon, 22 px left of its text.
  const scriptBlock = {
    x: script.x - 28,
    y: script.y - 4,
    width: 458,
    height: calls.y + calls.height - script.y + 6,
  };
  const worker = box(timeline, "worker-steps", "worker");
  const scriptView = { x: worker.x, y: script.y - 90, width: worker.width, height: 300 };
  const index = box(timeline, "search-index", "table");
  const query = box(timeline, "search", "query");
  const hits = box(timeline, "search", "hits");
  const searchView = union(query, crop(hits, { height: 300 }));
  const trends = box(timeline, "mission-control-host", "trends");
  const usage = box(timeline, "usage", "table");

  return [
    {
      id: "title",
      seconds: 3,
      render: () => (
        <Card title="Code60" lines={["The open-source software factory", "Specs in. Reviewed pull requests out."]} />
      ),
    },
    {
      id: "factory",
      seconds: 4.6,
      render: () => (
        <Shot
          {...shot}
          source={{ still: still("factory") }}
          to={pad(crop(board, { height: 300 }), 16)}
          title="An open-source software factory for your repos"
          overlay={(at) => (
            <>
              <Callout box={at(building)} label="Builds approved specs unattended" side="below" delay={s(0.9)} until={s(2.7)} />
              <Callout box={at(review)} label="Opens a reviewed pull request" side="below" delay={s(2.6)} />
            </>
          )}
        />
      ),
    },
    {
      id: "bring-your-own",
      seconds: 5,
      render: () => (
        <Shot
          {...shot}
          source={{ still: still("providers-page") }}
          to={pad(union(agent, key), 40)}
          then={{ to: pad(dialog, 16), at: s(2.6), still: still("providers") }}
          title="Bring your own key, or your own harness"
          overlay={(at) => (
            <>
              <Callout box={at(key)} label="Your own OpenRouter key" side="below" delay={s(0.9)} until={s(2.5)} />
              <Callout box={at(dialog)} label="Any agent that speaks ACP" side="below" delay={s(3.4)} />
            </>
          )}
        />
      ),
    },
    {
      id: "long-horizon",
      seconds: 6,
      render: () => (
        <Shot
          {...shot}
          source={{ still: still("workflow-repair") }}
          to={pad(workflowView, 8)}
          then={{ to: pad(workflowView, 8), at: s(3.1), still: still("workflow-done") }}
          title="Built for work that runs for hours, not minutes"
          overlay={(at) => (
            <>
              <Callout box={at(repairRow)} label="Failures are repaired, then re-checked" side="above" delay={s(0.8)} until={s(3.2)} />
              <Callout box={at(activity)} label="Every task has its own check" side="below" delay={s(3.4)} />
            </>
          )}
        />
      ),
    },
    {
      id: "parallel",
      seconds: 3.8,
      render: () => (
        <Shot
          {...shot}
          source={span(t("workers") - 0.1, t("mission-control-open") - 0.1, 3.8)}
          to={pad(workerRows, 30)}
          title="Parallel agents, each in its own Git worktree"
          overlay={(at) => (
            <Callout box={at(workers)} label="Nothing touches your checkout until you apply it" side="below" delay={s(1.1)} />
          )}
        />
      ),
    },
    {
      id: "specs",
      seconds: 5.6,
      render: () => (
        <Shot
          {...shot}
          source={{ still: still("spec-requirements") }}
          to={pad(requirements, 70)}
          then={{ to: pad(specPlan, 24), at: s(2.8), still: still("spec-plan") }}
          title="Spec first: intent, requirements, design, plan"
          overlay={(at) => (
            <>
              <Callout box={at(requirements)} label="Requirements in EARS form" side="below" delay={s(0.9)} until={s(2.7)} />
              <Callout box={at(specPlan)} label="A plan in stages and lanes" side="below" delay={s(3.6)} />
            </>
          )}
        />
      ),
    },
    {
      id: "code-mode",
      seconds: 4.6,
      render: () => (
        <Shot
          {...shot}
          source={span(t("code-mode") - 0.1, t("code-mode") + 0.3, 4.6)}
          to={pad(scriptView, 12)}
          title="Code Mode: one script instead of twenty tool calls"
          subtitle="Only the result goes back to the model"
          overlay={(at) => (
            <Callout box={at(scriptBlock)} label="Fewer tokens, fewer round trips" side="below" align="end" delay={s(1.2)} />
          )}
        />
      ),
    },
    {
      id: "search",
      seconds: 5,
      render: () => (
        <Shot
          {...shot}
          source={{ still: still("search-index") }}
          to={pad(crop(index, { width: 900 }), 16)}
          then={{ to: pad(searchView, 16), at: s(2.2), still: still("search") }}
          title="Index every repository"
          subtitle="Hybrid vector and keyword search, embedded offline"
        />
      ),
    },
    {
      id: "observability",
      seconds: 4.6,
      render: () => (
        <Shot
          {...shot}
          source={span(t("mission-control-host") - 0.1, t("mission-control-host") + 0.3, 4.6)}
          to={pad(trends, 12)}
          title="See every token, agent and core"
          subtitle="Live host monitoring beside every agent's work"
          overlay={(at) => {
            const chart = at(trends);
            return <Legend x={chart.x + 28} y={chart.y + 90} from={s(0.8)} to={s(4.4)} />;
          }}
        />
      ),
    },
    {
      id: "usage",
      seconds: 3.6,
      render: () => (
        <Shot
          {...shot}
          source={{ still: still("usage") }}
          to={pad(crop(usage, { width: 700 }), 16)}
          title="Tokens by provider, model and chat"
        />
      ),
    },
    {
      id: "end",
      seconds: 3.6,
      render: () => (
        <Card
          title="Code60"
          lines={["The open-source software factory", "Apache 2.0 · macOS, Linux and Windows"]}
          footer="github.com/CodeManufactoryLLC/Code60"
        />
      ),
    },
  ];
}

/** Frames in the whole video, counting the overlap of each crossfade once. */
export function heroFrames(timeline: Timeline) {
  const all = scenes(timeline);
  return all.reduce((total, scene) => total + s(scene.seconds), 0) - CROSSFADE * (all.length - 1);
}

/** The frame each scene starts on, for posters and checks. */
export function sceneStarts(timeline: Timeline) {
  let start = 0;
  return scenes(timeline).map((scene) => {
    const entry = { id: scene.id, start };
    start += s(scene.seconds) - CROSSFADE;
    return entry;
  });
}

export function Hero({ timeline }: { timeline: Timeline }) {
  let start = 0;
  return (
    <Backdrop>
      {scenes(timeline).map((scene) => {
        const from = start;
        start += s(scene.seconds) - CROSSFADE;
        return (
          <Sequence key={scene.id} from={from} durationInFrames={s(scene.seconds)} name={scene.id}>
            {scene.render()}
          </Sequence>
        );
      })}
    </Backdrop>
  );
}
