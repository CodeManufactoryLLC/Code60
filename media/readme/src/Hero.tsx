// The README hero video: a title, eight close-up scenes of one real Relay run, and an end card.
// Scene timing comes from the capture's marks, so a fresh capture lines up without edits.
import type { ReactNode } from "react";
import { Sequence } from "remotion";
import { Backdrop } from "./components/Backdrop";
import { Callout } from "./components/Callout";
import { Card } from "./components/Card";
import { Cursor } from "./components/Cursor";
import { Legend } from "./components/Legend";
import { Shot } from "./components/Shot";
import { CROSSFADE } from "./layout";
import { box, crop, mark, pad, type Timeline, union } from "./timeline";

export const FPS = 30;

type Scene = { id: string; seconds: number; render: () => ReactNode };

const s = (seconds: number) => Math.round(seconds * FPS);

export function scenes(timeline: Timeline): Scene[] {
  const t = (name: string) => mark(timeline, name).t;
  const plan = box(timeline, "plan-ready", "plan");
  const accept = box(timeline, "plan-ready", "accept");
  const planTop = crop(plan, { height: 330 });
  const workers = box(timeline, "workers", "workers");
  const trends = box(timeline, "mission-control-busy", "trends");
  const events = box(timeline, "mission-control-busy", "events");
  const worker = box(timeline, "worker-steps", "worker");
  const testRun = box(timeline, "worker-steps", "test");
  const steps = { x: worker.x, y: testRun.y - 190, width: worker.width, height: 240 };
  // The step's row, with its "execute / completed" status, so a label beside it covers nothing.
  const testRow = { ...testRun, width: testRun.width + 150 };
  const checks = box(timeline, "checked", "checks");
  const changed = box(timeline, "checked", "changed");
  const diff = box(timeline, "diff", "diff");
  // The list runs to the bottom of the panel; keep the ring around the four files.
  const files = crop(box(timeline, "diff", "files"), {
    height: Math.min(box(timeline, "diff", "files").height, 262),
  });
  const dialog = box(timeline, "providers", "dialog");
  const shot = { timeline };

  // Plays a stretch of the clip over the scene's length, so held moments read slowly.
  const span = (from: number, to: number, seconds: number) => ({
    video: from,
    rate: (to - from) / seconds,
  });
  const planScene = 4.6;
  const planFrom = t("plan-ready") - 0.3;
  const planRate = 0.23;
  const clickAt = s((t("plan-accepted") - planFrom) / planRate);

  return [
    {
      id: "title",
      seconds: 3,
      render: () => (
        <Card
          title="Code60"
          lines={[
            "Run a team of coding agents. Approve every change.",
            "Plans you accept, workers in isolated Git worktrees, every result checked.",
          ]}
        />
      ),
    },
    {
      id: "ask",
      seconds: 3.8,
      render: () => (
        <Shot
          {...shot}
          source={{ video: t("composer"), rate: 1 }}
          to={pad(box(timeline, "composer", "composer"), 40)}
          step="01 · Ask"
          title="Ask for a change in plain words"
        />
      ),
    },
    {
      id: "plan",
      seconds: planScene,
      render: () => (
        <Shot
          {...shot}
          source={{ video: planFrom, rate: planRate }}
          to={pad(planTop, 24)}
          step="02 · Plan"
          title="Relay drafts a plan. Nothing runs until you accept."
          overlay={(at) => {
            const target = at(accept);
            const centre = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
            return (
              <>
                <Callout box={target} label="You approve every plan" side="left" delay={s(0.9)} />
                <Cursor
                  from={{ x: centre.x - 420, y: centre.y + 260 }}
                  to={centre}
                  moveStart={s(1.2)}
                  clickAt={clickAt}
                />
              </>
            );
          }}
        />
      ),
    },
    {
      id: "fan-out",
      seconds: 3.4,
      render: () => (
        <Shot
          {...shot}
          source={span(t("workers") - 0.1, t("mission-control-open") - 0.1, 3.4)}
          to={pad(workers, 30)}
          step="03 · Run in parallel"
          title="Three agents, three isolated Git worktrees"
          overlay={(at) => (
            <Callout box={at(workers)} label="One worktree each" side="below" delay={s(1.1)} />
          )}
        />
      ),
    },
    {
      id: "mission-control",
      seconds: 5.6,
      render: () => (
        <Shot
          {...shot}
          source={span(t("mission-control-open") + 0.3, t("mission-control-busy") + 0.2, 5.6)}
          to={pad(trends, 12)}
          then={{ to: pad(events, 12), at: s(3.0) }}
          step="04 · Watch"
          title="Watch every agent live in Mission Control"
          overlay={(at) => {
            const chart = at(trends);
            return <Legend x={chart.x + 28} y={chart.y + 90} from={s(0.8)} to={s(3.2)} />;
          }}
        />
      ),
    },
    {
      id: "worker",
      seconds: 4,
      render: () => (
        <Shot
          {...shot}
          source={span(t("worker-steps") - 0.2, t("worker-steps") + 0.2, 4)}
          to={pad(steps, 16)}
          step="05 · Inspect"
          title="Every file read, edit and test is visible"
          overlay={(at) => (
            <Callout box={at(testRow)} label="Tests run inside the worktree" side="right" delay={s(1.2)} />
          )}
        />
      ),
    },
    {
      id: "checked",
      seconds: 4,
      render: () => (
        <Shot
          {...shot}
          source={span(t("checked"), t("checked") + 0.3, 4)}
          to={pad(checks, 20)}
          step="06 · Verify"
          title="Each result is checked against the plan"
          overlay={(at) => (
            <Callout box={at(changed)} label="Ready to review" side="right" delay={s(1.2)} />
          )}
        />
      ),
    },
    {
      id: "review",
      seconds: 4.4,
      render: () => (
        <Shot
          {...shot}
          source={{ still: timeline.stills.review?.frame ?? "stills/review.png" }}
          to={pad(union(files, diff), 16)}
          step="07 · Review"
          title="Review the diff before it touches your project"
          overlay={(at) => (
            <Callout box={at(files)} label="Every changed file" side="below" delay={s(1.2)} />
          )}
        />
      ),
    },
    {
      id: "providers",
      seconds: 3.2,
      render: () => (
        <Shot
          {...shot}
          source={{ still: timeline.stills.providers?.frame ?? "stills/providers.png" }}
          to={pad(crop(dialog, { height: 540 }), 20)}
          step="08 · Connect"
          title="Works with the agents you already use"
        />
      ),
    },
    {
      id: "end",
      seconds: 3.6,
      render: () => (
        <Card
          title="Code60"
          lines={[
            "Plan it. Run it in parallel. Review every change.",
            "Open source under Apache 2.0 · macOS, Linux and Windows",
          ]}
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
