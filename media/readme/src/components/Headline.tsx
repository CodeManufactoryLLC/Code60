import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { theme } from "../theme";

/** The one-line headline that says what the viewer is looking at, with an optional subline. */
export function Headline({
  title,
  subtitle,
  top,
  left,
  size = 56,
}: {
  title: string;
  subtitle?: string | undefined;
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
      <div style={{ fontSize: size, fontWeight: 600, lineHeight: 1.1, letterSpacing: "-0.01em" }}>
        {title}
      </div>
      {subtitle && (
        <div style={{ fontSize: size * 0.5, marginTop: 14, color: theme.muted }}>{subtitle}</div>
      )}
    </div>
  );
}
