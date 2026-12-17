import { useEffect, useState } from "react";

/** Milliseconds from `now` to the next whole second, so every clock ticks at the same moment. */
export const toNextSecond = (now: number): number => 1000 - (now % 1000);

/** The time a clock shows: its last tick while ticking and fresh, else the time now. */
export const clockTime = (active: boolean, clock: number, now: number): number =>
  active && now - clock < 1000 ? clock : now;

/**
 * The time, read again on each whole second while `active`, so every clock on the page (Queued's
 * timer and the strips that count down) ticks in step. While not active, or before the first tick
 * after it turns active, the time is read when drawn.
 */
export function useSecondClock(active: boolean): number {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const now = Date.now();
      setClock(now);
      timer = setTimeout(tick, toNextSecond(now));
    };
    tick();
    return () => clearTimeout(timer);
  }, [active]);
  return clockTime(active, clock, Date.now());
}
