import { Composition, Still, staticFile } from "remotion";
import "./fonts";
import { FPS, Hero, heroFrames } from "./Hero";
import { FramedStill, STILL_SIZE, stillSpecs } from "./Stills";
import { STAGE } from "./layout";
import type { Timeline } from "./timeline";

type Props = { timeline: Timeline | null };

/** Reads the capture's timeline.json from public/capture, which render.mjs fills in. */
async function loadTimeline(): Promise<Timeline> {
  const response = await fetch(staticFile("capture/timeline.json"));
  if (!response.ok) throw new Error("No capture found. Run `npm run readme:capture` first.");
  return (await response.json()) as Timeline;
}

const STILL_NAMES = ["plan", "workers", "mission-control", "review"] as const;

export function Root() {
  return (
    <>
      <Composition
        id="Hero"
        component={({ timeline }: Props) => (timeline ? <Hero timeline={timeline} /> : null)}
        fps={FPS}
        width={STAGE.width}
        height={STAGE.height}
        durationInFrames={FPS}
        defaultProps={{ timeline: null } as Props}
        calculateMetadata={async () => {
          const timeline = await loadTimeline();
          return { durationInFrames: heroFrames(timeline), props: { timeline } };
        }}
      />
      {STILL_NAMES.map((name) => (
        <Still
          key={name}
          id={`still-${name}`}
          component={({ timeline }: Props) =>
            timeline ? <FramedStill timeline={timeline} name={name} /> : null
          }
          width={STILL_SIZE.width}
          height={STILL_SIZE.height}
          defaultProps={{ timeline: null } as Props}
          calculateMetadata={async () => {
            const timeline = await loadTimeline();
            if (!stillSpecs(timeline)[name]) throw new Error(`No still named ${name}`);
            return { props: { timeline } };
          }}
        />
      ))}
    </>
  );
}
