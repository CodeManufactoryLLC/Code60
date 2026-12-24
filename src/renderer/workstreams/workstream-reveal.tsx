import { type ReactNode, useState } from "react";

/**
 * Content that slides open and closed. It is first drawn when it opens and then kept, so there is
 * something to show while it closes and it reopens as the person left it. Closed, it is hidden from
 * the keyboard and assistive technology too.
 */
export function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  const [drawn, setDrawn] = useState(open);
  if (open && !drawn) setDrawn(true);
  return (
    <div className="workstream-reveal" data-open={open || undefined}>
      <div>{(open || drawn) && children}</div>
    </div>
  );
}
