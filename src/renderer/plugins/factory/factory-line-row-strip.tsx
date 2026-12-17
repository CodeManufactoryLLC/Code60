import { type ReactNode, useEffect, useState } from "react";
import type { LineRow } from "./factory-line.js";
import type { LinePull } from "./factory-line-pull.js";
import { rowProgress } from "./factory-line-row-progress.js";
import { FactoryLineStrip } from "./factory-line-strip.js";

/** How often a spec in Needs attention updates how long ago it stopped. */
const LINE_STOPPED_CLOCK_MS = 30_000;

/**
 * A spec's progress strip on the line, by its stage, or `fallback` when its stage has none (such
 * as Running's workflow stages bar). A spec in Needs attention reads the clock to say how long
 * ago it stopped; `now` is for tests.
 */
export function FactoryLineRowStrip({
  row,
  pulls,
  now,
  fallback,
}: {
  row: LineRow;
  pulls?: readonly LinePull[] | undefined;
  now?: number | undefined;
  fallback?: ReactNode;
}) {
  const [clock, setClock] = useState(() => Date.now());
  const counting = !!row.stalled && now === undefined;
  useEffect(() => {
    if (!counting) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), LINE_STOPPED_CLOCK_MS);
    return () => clearInterval(timer);
  }, [counting]);
  const progress = rowProgress(row, { now: now ?? clock, pulls });
  return progress ? <FactoryLineStrip progress={progress} /> : (fallback ?? null);
}
