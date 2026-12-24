import { type AnimationEvent, type CSSProperties, useMemo } from "react";
import { pulseDelay } from "./campaign-model.js";

/** The name of the animation in campaigns.scss that a working bar runs. */
export const PULSE_ANIMATION = "campaign-pulse";

/**
 * Pins the element's pulse to the page's clock: its start time and its delay add up to the
 * clock's zero, so it is in the phase of every other pulse. A bar's animation can start long
 * after the bar was drawn (a hidden tab or a collapsed card starts it only once it is shown), so
 * the delay set at drawing time is not enough on its own.
 */
export function alignPulse(element: Pick<Element, "getAnimations">) {
  for (const animation of element.getAnimations()) {
    if (!("animationName" in animation) || animation.animationName !== PULSE_ANIMATION) continue;
    const start = -Number(animation.effect?.getTiming().delay ?? 0);
    if (animation.startTime !== start) animation.startTime = start;
  }
}

const aligned = (event: AnimationEvent<Element>) => {
  if (event.animationName === PULSE_ANIMATION) alignPulse(event.currentTarget);
};

/**
 * What a bar's element carries to pulse while its task or pull request is being worked on, and
 * nothing once it is not. The delay puts the pulse in step from its first frame when it starts
 * as it is drawn; `alignPulse` corrects one that starts later. `empty` says nothing of the bar is
 * filled yet, and then its track pulses in the fill's place.
 */
export function usePulse(working: boolean, empty: boolean) {
  const delay = useMemo(
    () => (working ? pulseDelay(globalThis.performance.now()) : undefined),
    [working],
  );
  return delay === undefined
    ? {}
    : {
        "data-pulse": empty ? "track" : "fill",
        style: { "--campaign-pulse-delay": delay } as CSSProperties,
        onAnimationStart: aligned,
      };
}
