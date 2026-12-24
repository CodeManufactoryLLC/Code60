import { ChevronDown } from "@carbon/icons-react";
import { type ReactNode, useEffect, useState } from "react";
import { Reveal } from "./workstream-reveal.js";

/** A closed-at-first group of what is out of the way, with how many it holds. */
export function Group({
  label,
  count,
  reveal = false,
  children,
}: {
  label: string;
  count: number;
  /** What is shown now is in here, so the group opens. */
  reveal?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(reveal);
  useEffect(() => {
    if (reveal) setOpen(true);
  }, [reveal]);
  return (
    <div className="workstream-group">
      <button
        type="button"
        className="workstream-group-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>{`${label} (${count})`}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      <Reveal open={open}>{children}</Reveal>
    </div>
  );
}
