import { useRef } from "react";

/** True when two values serialize alike: a fresh snapshot often repeats the same chats and runs. */
export function sameJson(a: unknown, b: unknown) {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Keeps the previous value while `equal` says nothing changed, so what reads it does not render
 * again for a snapshot that repeats what it shows.
 */
export function useStable<T>(value: T, equal: (a: T, b: T) => boolean): T {
  const kept = useRef(value);
  if (!Object.is(kept.current, value) && !equal(kept.current, value)) kept.current = value;
  return kept.current;
}
