import { interpolate, useCurrentFrame } from "remotion";
import { theme } from "../theme";

/** Mission Control's own series colours (G100), so the chart's lines can be named. */
export const SERIES = [
  { label: "Agents running", color: "#a56eff" },
  { label: "Agents working", color: "#42be65" },
  { label: "Tool calls", color: "#ff832b" },
  { label: "Token spend", color: "#4589ff" },
];

/** A row of named swatches at a screen position, shown between two frames. */
export function Legend({ x, y, from, to }: { x: number; y: number; from: number; to: number }) {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [from, from + 10, to - 10, to], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: y,
        opacity,
        display: "flex",
        gap: 14,
        padding: "12px 18px",
        borderRadius: 14,
        background: "rgba(11, 15, 16, 0.85)",
        border: `1px solid ${theme.border}`,
        boxShadow: "0 10px 30px rgba(0, 0, 0, 0.45)",
      }}
    >
      {SERIES.map((series) => (
        <div key={series.label} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 24, fontWeight: 500 }}>
          <span style={{ width: 22, height: 5, borderRadius: 3, background: series.color }} />
          {series.label}
        </div>
      ))}
    </div>
  );
}
