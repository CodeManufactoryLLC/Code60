import type { ReactNode } from "react";
import { AbsoluteFill } from "remotion";
import { theme } from "../theme";

/** The dark stage behind every scene and still, with a soft accent glow. */
export function Backdrop({ children }: { children: ReactNode }) {
  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(1200px 700px at 20% 0%, ${theme.backgroundGlow}, transparent 70%), radial-gradient(900px 600px at 100% 100%, rgba(63, 184, 171, 0.10), transparent 70%), ${theme.background}`,
        fontFamily: theme.font,
        color: theme.text,
      }}
    >
      {children}
    </AbsoluteFill>
  );
}
