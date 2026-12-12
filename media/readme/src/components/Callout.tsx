import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { Box } from "../timeline";
import { theme } from "../theme";

export type Side = "above" | "below" | "left" | "right";

/**
 * An accent ring around something on screen, with a short label beside it. `box` is already in
 * screen pixels; `delay` is in frames from the start of the scene.
 */
export function Callout({
  box,
  label,
  side = "below",
  delay = 0,
  until,
  align = "start",
  radius = 10,
  scale = 1,
}: {
  box: Box;
  label?: string;
  side?: Side;
  delay?: number;
  /** The frame it has faded out by, when another callout takes its place. */
  until?: number;
  /** For labels above or below: line up with the ring's left edge, or its right edge to clear text on the left. */
  align?: "start" | "end";
  radius?: number;
  scale?: number;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - delay, fps, config: { damping: 18, mass: 0.7 } });
  const gap = 10 * scale;
  const ring = {
    left: box.x - gap,
    top: box.y - gap,
    width: box.width + gap * 2,
    height: box.height + gap * 2,
  };
  const fade =
    until === undefined
      ? 1
      : interpolate(frame, [until - 8, until], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  if (fade === 0) return null;
  const grow = interpolate(enter, [0, 1], [1.08, 1]);
  const labelStyle: React.CSSProperties = {
    position: "absolute",
    whiteSpace: "nowrap",
    background: theme.accentDeep,
    border: `1px solid ${theme.accent}`,
    color: theme.text,
    fontSize: 26 * scale,
    fontWeight: 500,
    padding: `${10 * scale}px ${18 * scale}px`,
    borderRadius: 999,
    boxShadow: "0 10px 30px rgba(0, 0, 0, 0.45)",
    opacity: interpolate(enter, [0.3, 1], [0, 1], { extrapolateLeft: "clamp" }),
  };
  const offset = 18 * scale;
  const across: React.CSSProperties =
    align === "end" ? { right: `calc(100% - ${ring.left + ring.width}px)` } : { left: Math.max(20, ring.left) };
  const place: Record<Side, React.CSSProperties> = {
    // Kept inside the frame, so a ring flush with its left edge still shows its whole label.
    below: { ...across, top: ring.top + ring.height + offset },
    above: { ...across, bottom: `calc(100% - ${ring.top - offset}px)` },
    right: { left: ring.left + ring.width + offset, top: ring.top + ring.height / 2, translate: "0 -50%" },
    left: { right: `calc(100% - ${ring.left - offset}px)`, top: ring.top + ring.height / 2, translate: "0 -50%" },
  };
  return (
    <div style={{ opacity: fade }}>
      <div
        style={{
          position: "absolute",
          ...ring,
          borderRadius: radius * scale,
          border: `${3 * scale}px solid ${theme.accent}`,
          boxShadow: `0 0 0 ${6 * scale}px rgba(63, 184, 171, 0.18), 0 0 ${40 * scale}px rgba(63, 184, 171, 0.35)`,
          opacity: interpolate(enter, [0, 0.4], [0, 1], { extrapolateRight: "clamp" }),
          transform: `scale(${grow})`,
        }}
      />
      {label && <div style={{ ...labelStyle, ...place[side] }}>{label}</div>}
    </div>
  );
}
