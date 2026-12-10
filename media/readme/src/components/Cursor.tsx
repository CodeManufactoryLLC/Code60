import { interpolate, Easing, useCurrentFrame } from "remotion";
import { theme } from "../theme";

/**
 * A pointer that glides to a point and clicks, since screenshots never show the real mouse.
 * Positions are screen pixels; frames are from the start of the scene.
 */
export function Cursor({
  from,
  to,
  moveStart,
  clickAt,
}: {
  from: { x: number; y: number };
  to: { x: number; y: number };
  moveStart: number;
  clickAt: number;
}) {
  const frame = useCurrentFrame();
  const progress = interpolate(frame, [moveStart, clickAt - 4], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(0.33, 0, 0.15, 1),
  });
  const x = from.x + (to.x - from.x) * progress;
  const y = from.y + (to.y - from.y) * progress;
  const press = interpolate(frame, [clickAt - 2, clickAt, clickAt + 4], [1, 0.86, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const ripple = interpolate(frame, [clickAt, clickAt + 16], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const visible = interpolate(frame, [moveStart - 6, moveStart], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <div style={{ position: "absolute", left: x, top: y, opacity: visible, pointerEvents: "none" }}>
      {ripple > 0 && ripple < 1 && (
        <div
          style={{
            position: "absolute",
            left: -40 * ripple,
            top: -40 * ripple,
            width: 80 * ripple,
            height: 80 * ripple,
            borderRadius: "50%",
            border: `3px solid ${theme.accent}`,
            opacity: 1 - ripple,
          }}
        />
      )}
      <svg
        width="34"
        height="40"
        viewBox="0 0 17 20"
        style={{ transform: `scale(${press})`, transformOrigin: "0 0", filter: "drop-shadow(0 3px 6px rgba(0,0,0,0.6))" }}
      >
        <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" fill="#ffffff" stroke="#111" strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
