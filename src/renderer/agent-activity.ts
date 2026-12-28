import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import { conversationId } from "./chats.js";
import type { ShownActivity } from "./inherited-activity.js";

/**
 * What a conversation is doing, as its activity spinner shows it: taking its own turn, or idle
 * while agents it dispatched still work ("monitoring"). Its own turn wins over its agents.
 */
export type AgentActivity =
  { kind: "working" } | { kind: "monitoring"; agents: number } | { kind: "idle" };

/** A run that is starting or taking a turn; one waiting on an approval is not at work. */
export const isAtWork = (status: string | undefined): boolean =>
  status === "running" || status === "queued";

const runStatus = (run: DesktopRun) => run.view?.status ?? run.record.status;

/**
 * How many agents this conversation dispatched are at work now: the workers it lists, and Relay
 * workers it owns. Retired workers are over and do not count.
 */
export function monitoredAgents(
  chat: OrchestrationChat | undefined,
  runs: readonly DesktopRun[],
): number {
  const id = chat && conversationId(chat);
  if (!chat || !id) return 0;
  const listed = new Set(chat.workers ?? []);
  const retired = new Set(chat.retiredWorkers ?? []);
  let count = 0;
  for (const run of runs) {
    const runId = run.record.id;
    if (runId === id || retired.has(runId)) continue;
    const owned =
      listed.has(runId) ||
      (chat.conversationId !== undefined && run.relay?.conversationId === chat.conversationId);
    if (owned && isAtWork(runStatus(run))) count++;
  }
  return count;
}

export function agentActivity(working: boolean, monitoring: number): AgentActivity {
  if (working) return { kind: "working" };
  if (monitoring > 0) return { kind: "monitoring", agents: monitoring };
  return { kind: "idle" };
}

/** The activity in words, for its tooltip; nothing while idle. */
export function activityLabel(activity: AgentActivity): string | undefined {
  switch (activity.kind) {
    case "working":
      return "Working";
    case "monitoring":
      return `Monitoring ${activity.agents} ${activity.agents === 1 ? "agent" : "agents"}`;
    default:
      return undefined;
  }
}

/** Attributes that show the activity spinner; monitoring marks it so it can look calmer. */
export function activityAttributes(activity: AgentActivity): {
  "data-working"?: string;
  "data-activity"?: "working" | "monitoring";
} {
  return activity.kind === "idle" ? {} : { "data-working": "", "data-activity": activity.kind };
}

/**
 * What puts the spotlight on a label (`carbon/_spotlight.scss`): the attribute goes on the
 * element that holds the label's text. `own` is the element's own activity and `inherited` that
 * of something folded away inside it; both look the same.
 */
export function spotlightAttributes(shown: ShownActivity): {
  "data-spotlight"?: "own" | "inherited";
} {
  return shown ? { "data-spotlight": shown } : {};
}

/** The same for an element that draws its label inside its shadow root, on its `name` part. */
export function spotlightHostAttributes(shown: ShownActivity): {
  "data-spotlight-host"?: "own" | "inherited";
} {
  return shown ? { "data-spotlight-host": shown } : {};
}

/** The CSS animation name shared by every working and monitoring spinner. */
export const SPIN_ANIMATION = "wheel-spin";
/** The CSS animation name of every spotlight. */
export const SPOTLIGHT_ANIMATION = "label-spotlight";
/** Animations kept in step across the page, so every spotlight sweeps at the same moment. */
const IN_STEP: ReadonlySet<string> = new Set([
  SPIN_ANIMATION,
  SPOTLIGHT_ANIMATION,
  `${SPOTLIGHT_ANIMATION}-rtl`,
]);
/** Elements whose shadow root may hold such an animation. */
const SHADOW_HOSTS = "[data-working], [data-spotlight-host]";

type WorkingAnimationRoot = Pick<Document, "getAnimations"> & {
  querySelectorAll?: Document["querySelectorAll"];
};

function alignAnimations(animations: readonly Animation[]): void {
  for (const animation of animations) {
    if (!("animationName" in animation) || !IN_STEP.has(String(animation.animationName))) {
      continue;
    }
    // Setting a start time would set a spinner paused in a hidden view turning again.
    if (animation.playState === "paused") continue;
    const start = 0 - Number(animation.effect?.getTiming().delay ?? 0);
    if (animation.startTime !== start) animation.startTime = start;
  }
}

/**
 * Pins every active spinner animation (across light DOM and open shadow roots
 * of `[data-working]` hosts) to the page timeline's zero, so all spinners turn in unison
 * regardless of when each agent started or its card/tab became visible.
 */
export function alignSpinners(root: WorkingAnimationRoot): void {
  alignAnimations(root.getAnimations());
  if (typeof root.querySelectorAll === "function") {
    for (const host of root.querySelectorAll(SHADOW_HOSTS)) {
      const shadow = host.shadowRoot;
      if (shadow && typeof shadow.getAnimations === "function") {
        alignAnimations(shadow.getAnimations());
      }
    }
  }
}

/**
 * Synchronizes spinners whenever one starts animating in the document or a
 * `[data-working]` host is added/updated (including Shadow DOM hosts whose `animationstart`
 * events do not bubble across shadow boundaries). Returns a cleanup function.
 */
export function watchSpinners(
  page: WorkingAnimationRoot &
    Pick<Document, "addEventListener" | "removeEventListener"> & {
      documentElement?: Element | null;
    },
): () => void {
  let frame: number | undefined;
  const scheduleAlign = () => {
    if (frame !== undefined || typeof requestAnimationFrame !== "function") {
      if (typeof requestAnimationFrame !== "function") alignSpinners(page);
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = undefined;
      alignSpinners(page);
    });
  };
  const onStart = (event: Event) => {
    if (IN_STEP.has((event as AnimationEvent).animationName)) {
      alignSpinners(page);
    }
  };
  page.addEventListener("animationstart", onStart, { capture: true });
  let observer: MutationObserver | undefined;
  if (typeof MutationObserver === "function" && page.documentElement) {
    observer = new MutationObserver(scheduleAlign);
    observer.observe(page.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-working", "data-activity", "data-spotlight", "data-spotlight-host"],
    });
  }
  alignSpinners(page);
  return () => {
    page.removeEventListener("animationstart", onStart, { capture: true });
    observer?.disconnect();
    if (frame !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frame);
    }
  };
}

/** A row's tooltip: its activity first, then what else it already named (a handle's name). */
export function activityTooltip(
  activity: AgentActivity,
  rest: string | undefined,
): string | undefined {
  return [activityLabel(activity), rest].filter(Boolean).join(" · ") || undefined;
}
