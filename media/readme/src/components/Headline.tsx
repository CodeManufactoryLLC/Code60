import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { theme } from "../theme";

/** The step label and one-line headline that say what the viewer is looking at. */
export function Headline({
  step,
  title,
  top,
  left,
  size = 56,
}: {
  step: string;
  title: string;
  top: number;
  left: number;
  size?: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 200 }, durationInFrames: 18 });
  return (
    <div
      style={{
        position: "absolute",
        top,
        left,
        opacity: enter,
        transform: `translateY(${interpolate(enter, [0, 1], [18, 0])}px)`,
      }}
    >
      <div
        style={{
          fontSize: size * 0.36,
          fontWeight: 600,
          letterSpacing: "0.14em",
          textTransform: "uppercase",
          color: theme.accent,
          marginBottom: size * 0.18,
        }}
      >
        {step}
      </div>
      <div style={{ fontSize: size, fontWeight: 600, lineHeight: 1.1, letterSpacing: "-0.01em" }}>
        {title}
      </div>
    </div>
  );
}
