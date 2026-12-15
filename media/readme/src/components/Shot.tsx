import type { ReactNode } from "react";
import {
  AbsoluteFill,
  Easing,
  Img,
  interpolate,
  OffthreadVideo,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { type Camera, focus, mix, overview, project } from "../camera";
import { CROSSFADE, HEADLINE, VIEWPORT } from "../layout";
import { theme } from "../theme";
import type { Box, Timeline } from "../timeline";
import { Headline } from "./Headline";

export type Source = { video: number; rate?: number } | { still: string };

export type ShotProps = {
  timeline: Timeline;
  source: Source;
  /** What the camera starts on (default: the whole window) and settles on. */
  from?: Box;
  to: Box;
  /** Frames from the start of the shot until the camera has settled. */
  settle?: number;
  /**
   * An optional second move: the box to pan to, the frame it starts on, and a still that fades
   * in over the pan when the first source has moved on by then.
   */
  then?: { to: Box; at: number; still?: string };
  title: string;
  subtitle?: string;
  /** Drawn over the viewport, in viewport pixels; `at` maps a window box to the screen. */
  overlay?: (at: (b: Box) => Box, camera: Camera) => ReactNode;
};

/** One scene: a headline over a framed, moving camera on the captured app. */
export function Shot({
  timeline,
  source,
  from,
  to,
  settle = 36,
  then,
  title,
  subtitle,
  overlay,
}: ShotProps) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const size = { width: VIEWPORT.width, height: VIEWPORT.height };
  const window = timeline.viewport;
  const start = from ? focus(from, size, window) : overview(size, window);
  const end = focus(to, size, window);
  const progress = interpolate(frame, [4, settle], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.45, 0, 0.2, 1),
  });
  let settled = mix(start, end, progress);
  let pan = 0;
  if (then) {
    pan = interpolate(frame, [then.at, then.at + 30], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: Easing.bezier(0.45, 0, 0.2, 1),
    });
    settled = mix(settled, focus(then.to, size, window), pan);
  }
  // The camera holds still once it settles: a slow drift would change every pixel of every
  // frame, which makes the README GIF several times larger.
  const camera: Camera = settled;
  const at = (b: Box) => project(b, camera);
  const media = {
    position: "absolute" as const,
    left: camera.x,
    top: camera.y,
    width: window.width * camera.scale,
    height: window.height * camera.scale,
  };
  const opacity = interpolate(
    frame,
    [0, CROSSFADE, durationInFrames - CROSSFADE, durationInFrames],
    [0, 1, 1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  return (
    <AbsoluteFill style={{ opacity }}>
      <Headline title={title} subtitle={subtitle} {...HEADLINE} />
      <div
        style={{
          position: "absolute",
          left: VIEWPORT.x,
          top: VIEWPORT.y,
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          overflow: "hidden",
          borderRadius: 20,
          border: `1px solid ${theme.border}`,
          background: theme.surface,
          boxShadow: "0 40px 120px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(0, 0, 0, 0.4)",
        }}
      >
        {"video" in source ? (
          <OffthreadVideo
            src={staticFile("capture/app.mp4")}
            trimBefore={Math.round(source.video * fps)}
            playbackRate={source.rate ?? 1}
            muted
            style={media}
          />
        ) : (
          <Img src={staticFile(`capture/${source.still}`)} style={media} />
        )}
        {then?.still && pan > 0 && (
          <Img src={staticFile(`capture/${then.still}`)} style={{ ...media, opacity: pan }} />
        )}
        {overlay?.(at, camera)}
      </div>
    </AbsoluteFill>
  );
}
