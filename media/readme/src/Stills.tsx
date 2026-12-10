// Framed, labelled close-ups for the README's feature sections, made from the capture's
// full-frame stills so they match the video.
import { Img, staticFile } from "remotion";
import { focus, project } from "./camera";
import { Backdrop } from "./components/Backdrop";
import { Callout, type Side } from "./components/Callout";
import { Legend } from "./components/Legend";
import { theme } from "./theme";
import { type Box, box, crop, pad, type Timeline, union } from "./timeline";

export const STILL_SIZE = { width: 1600, height: 1000 };
const FRAME = { x: 64, y: 64, width: 1472, height: 872 };

type StillSpec = {
  still: string;
  focus: Box;
  callouts: { box: Box; label: string; side: Side }[];
  /** Names the chart's lines, at the top left of this box. */
  legend?: Box;
};

/** The framed stills, one per point the README makes. render.mjs keeps the same list. */
export const STILL_NAMES = [
  "factory",
  "providers",
  "workflow",
  "workers",
  "specs",
  "code-mode",
  "search",
  "mission-control",
] as const;

export function stillSpecs(timeline: Timeline): Record<string, StillSpec> {
  const board = box(timeline, "factory", "board");
  const review = box(timeline, "factory", "review");
  const agent = box(timeline, "providers-page", "agent");
  const key = box(timeline, "providers-page", "key");
  const dialog = box(timeline, "providers", "dialog");
  const repair = box(timeline, "workflow-repair", "tasks");
  const activity = box(timeline, "workflow-repair", "activity");
  const workers = box(timeline, "workers", "workers");
  const testRun = box(timeline, "worker-steps", "test");
  const requirements = box(timeline, "spec-requirements", "requirements");
  const specPlan = box(timeline, "spec-plan", "plan");
  const specChat = box(timeline, "spec-plan", "chat");
  const script = box(timeline, "code-mode", "script");
  const calls = box(timeline, "code-mode", "calls");
  const worker = box(timeline, "worker-steps", "worker");
  const query = box(timeline, "search", "query");
  const hits = box(timeline, "search", "hits");
  const trends = box(timeline, "mission-control-host", "trends");
  const events = box(timeline, "mission-control-host", "events");
  return {
    factory: {
      still: "stills/factory.png",
      focus: pad(crop(board, { height: 420 }), 12),
      callouts: [{ box: review, label: "A reviewed pull request", side: "below" }],
    },
    providers: {
      still: "stills/providers-page.png",
      focus: pad(union(agent, key, { x: 96, y: 120, width: 960, height: 200 }), 24),
      callouts: [{ box: key, label: "Your own OpenRouter key", side: "below" }],
    },
    workflow: {
      still: "stills/workflow-repair.png",
      focus: pad({ x: 96, y: 150, width: 736, height: 600 }, 8),
      callouts: [{ box: crop(repair, { height: 52 }), label: "Repaired, then re-checked", side: "above" }],
    },
    workers: {
      still: "stills/worker.png",
      focus: pad(union(workers, { ...testRun, x: testRun.x + 420 }), 40),
      callouts: [{ box: workers, label: "One isolated worktree per task", side: "below" }],
    },
    specs: {
      still: "stills/spec-plan.png",
      focus: pad(union(specPlan, { ...specChat, height: 1, y: specPlan.y }), 24),
      callouts: [{ box: specPlan, label: "A plan in stages and lanes", side: "below" }],
    },
    "code-mode": {
      still: "stills/code-mode.png",
      focus: pad({ x: worker.x, y: script.y - 90, width: worker.width, height: 320 }, 12),
      callouts: [{ box: union(script, calls), label: "One script, every call recorded", side: "below" }],
    },
    search: {
      still: "stills/search.png",
      focus: pad(union(query, crop(hits, { height: 360 })), 16),
      callouts: [],
    },
    "mission-control": {
      still: "stills/mission-control-host.png",
      focus: pad(union(trends, events), 8),
      callouts: [],
      legend: trends,
    },
  };
}

export function FramedStill({ timeline, name }: { timeline: Timeline; name: string }) {
  const spec = stillSpecs(timeline)[name];
  if (!spec) throw new Error(`No still named ${name}`);
  const size = { width: FRAME.width, height: FRAME.height };
  const camera = focus(spec.focus, size, timeline.viewport);
  return (
    <Backdrop>
      <div
        style={{
          position: "absolute",
          left: FRAME.x,
          top: FRAME.y,
          width: FRAME.width,
          height: FRAME.height,
          overflow: "hidden",
          borderRadius: 20,
          border: `1px solid ${theme.border}`,
          background: theme.surface,
          boxShadow: "0 40px 120px rgba(0, 0, 0, 0.6)",
        }}
      >
        <Img
          src={staticFile(`capture/${spec.still}`)}
          style={{
            position: "absolute",
            left: camera.x,
            top: camera.y,
            width: timeline.viewport.width * camera.scale,
            height: timeline.viewport.height * camera.scale,
          }}
        />
        {spec.legend && (() => {
          const chart = project(spec.legend, camera);
          return <Legend x={chart.x + 24} y={chart.y + 70} from={-20} to={Number.MAX_SAFE_INTEGER} />;
        })()}
        {spec.callouts.map((callout) => (
          <Callout key={callout.label} {...callout} box={project(callout.box, camera)} delay={-60} />
        ))}
      </div>
    </Backdrop>
  );
}
