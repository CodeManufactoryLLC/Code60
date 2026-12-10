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

export function stillSpecs(timeline: Timeline): Record<string, StillSpec> {
  const plan = box(timeline, "plan-ready", "plan");
  const accept = box(timeline, "plan-ready", "accept");
  const workers = box(timeline, "workers", "workers");
  const testRun = box(timeline, "worker-steps", "test");
  const trends = box(timeline, "mission-control-busy", "trends");
  const events = box(timeline, "mission-control-busy", "events");
  const files = crop(box(timeline, "diff", "files"), {
    height: Math.min(box(timeline, "diff", "files").height, 262),
  });
  const diff = box(timeline, "diff", "diff");
  return {
    plan: {
      still: "stills/plan.png",
      focus: pad(union(crop(plan, { height: 340 }), { x: plan.x - 580, y: plan.y, width: 1, height: 1 }), 20),
      callouts: [{ box: accept, label: "Nothing runs until you accept", side: "left" }],
    },
    workers: {
      still: "stills/worker.png",
      focus: pad(union(workers, { ...testRun, x: testRun.x + 420 }), 40),
      callouts: [
        { box: workers, label: "One isolated worktree per task", side: "below" },
        {
          box: { ...testRun, width: testRun.width + 150 },
          label: "Every step, including the tests",
          side: "right",
        },
      ],
    },
    "mission-control": {
      still: "stills/mission-control.png",
      focus: pad(union(trends, events), 8),
      callouts: [],
      legend: trends,
    },
    review: {
      still: "stills/review.png",
      focus: pad(union(files, diff), 16),
      callouts: [{ box: files, label: "Every changed file, with its diff", side: "below" }],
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
