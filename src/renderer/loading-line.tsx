import { spotlightAttributes } from "./agent-activity.js";

/**
 * What is loading, on one line. Its words carry the spotlight (`carbon/_spotlight.scss`) while
 * the line shows; the line is a live region, so the words are announced when it appears.
 */
export function LoadingLine({ description }: { description: string }) {
  return (
    <div className="loading-line" aria-live="assertive">
      <span {...spotlightAttributes("own")}>{description}</span>
    </div>
  );
}
