import { AbsoluteFill, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { CROSSFADE } from "../layout";
import { theme } from "../theme";

/** The opening and closing cards: the icon, the name and a line or two. */
export function Card({ title, lines, footer }: { title: string; lines: string[]; footer?: string }) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const enter = (delay: number) =>
    spring({ frame: frame - delay, fps, config: { damping: 200 }, durationInFrames: 22 });
  const rise = (delay: number) => ({
    opacity: enter(delay),
    transform: `translateY(${interpolate(enter(delay), [0, 1], [24, 0])}px)`,
  });
  const opacity = interpolate(
    frame,
    [0, CROSSFADE, durationInFrames - CROSSFADE, durationInFrames],
    [0, 1, 1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  return (
    <AbsoluteFill style={{ opacity, alignItems: "center", justifyContent: "center", textAlign: "center" }}>
      <Img
        src={staticFile("icon.png")}
        style={{ width: 132, height: 132, borderRadius: 28, marginBottom: 36, ...rise(0) }}
      />
      <div style={{ fontSize: 96, fontWeight: 600, letterSpacing: "-0.02em", ...rise(4) }}>{title}</div>
      {lines.map((line, index) => (
        <div
          key={line}
          style={{
            fontSize: index === 0 ? 40 : 30,
            fontWeight: index === 0 ? 500 : 400,
            color: index === 0 ? theme.text : theme.muted,
            marginTop: index === 0 ? 24 : 14,
            maxWidth: 1400,
            ...rise(10 + index * 5),
          }}
        >
          {line}
        </div>
      ))}
      {footer && (
        <div
          style={{
            position: "absolute",
            bottom: 90,
            fontSize: 26,
            color: theme.accent,
            letterSpacing: "0.06em",
            ...rise(20),
          }}
        >
          {footer}
        </div>
      )}
    </AbsoluteFill>
  );
}
