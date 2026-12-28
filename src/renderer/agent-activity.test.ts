import { describe, expect, it } from "vitest";
import type { DesktopRun, OrchestrationChat } from "../bridge/index.js";
import {
  activityAttributes,
  activityLabel,
  activityTooltip,
  agentActivity,
  alignSpinners,
  monitoredAgents,
  SPIN_ANIMATION,
  SPOTLIGHT_ANIMATION,
  spotlightAttributes,
  spotlightHostAttributes,
  watchSpinners,
} from "./agent-activity.js";

const run = (id: string, status: string, relay?: string) =>
  ({
    record: { id, status },
    ...(relay ? { relay: { conversationId: relay } } : {}),
  }) as unknown as DesktopRun;

const chat = {
  kind: "project",
  conversationId: "conv-1",
  run: { id: "chat-1", status: "idle", pending: [] },
  workers: ["w-running", "w-queued", "w-finished", "w-retired"],
  retiredWorkers: ["w-retired"],
} as unknown as OrchestrationChat;

describe("agent activity", () => {
  it("counts the agents a chat dispatched that are at work", () => {
    const runs = [
      run("chat-1", "running"),
      run("w-running", "running"),
      run("w-queued", "queued"),
      run("w-finished", "finished"),
      run("w-retired", "running"),
      run("w-relay", "running", "conv-1"),
      run("w-relay-waiting", "waiting", "conv-1"),
      run("w-other", "running", "conv-2"),
    ];
    expect(monitoredAgents(chat, runs)).toBe(3);
    expect(monitoredAgents(undefined, runs)).toBe(0);
  });

  it("names each activity, with its own turn first", () => {
    expect(activityLabel(agentActivity(true, 2))).toBe("Working");
    expect(activityLabel(agentActivity(false, 1))).toBe("Monitoring 1 agent");
    expect(activityLabel(agentActivity(false, 2))).toBe("Monitoring 2 agents");
    expect(activityLabel(agentActivity(false, 0))).toBeUndefined();
  });

  it("marks the spinner and joins the tooltip with a handle's name", () => {
    expect(activityAttributes(agentActivity(false, 0))).toEqual({});
    expect(activityAttributes(agentActivity(false, 3))).toEqual({
      "data-working": "",
      "data-activity": "monitoring",
    });
    expect(activityTooltip(agentActivity(true, 0), "calm-fox")).toBe("Working · calm-fox");
    expect(activityTooltip(agentActivity(false, 0), "calm-fox")).toBe("calm-fox");
    expect(activityTooltip(agentActivity(false, 0), undefined)).toBeUndefined();
  });

  it("marks a label for the spotlight, on itself or on the host of its shadow root", () => {
    expect(spotlightAttributes(undefined)).toEqual({});
    expect(spotlightAttributes("own")).toEqual({ "data-spotlight": "own" });
    expect(spotlightAttributes("inherited")).toEqual({ "data-spotlight": "inherited" });
    expect(spotlightHostAttributes(undefined)).toEqual({});
    expect(spotlightHostAttributes("own")).toEqual({ "data-spotlight-host": "own" });
  });

  it("keeps every spotlight in step, on labels and inside shadow roots", () => {
    expect(SPOTLIGHT_ANIMATION).toBe("label-spotlight");
    const animation = (startTime: number) => ({
      animationName: SPOTLIGHT_ANIMATION,
      startTime,
      effect: { getTiming: () => ({ delay: 0 }) },
    });
    const late = animation(4_321);
    const inShadow = animation(6_000);
    let asked = "";
    alignSpinners({
      getAnimations: () => [late] as unknown as Animation[],
      querySelectorAll: ((selector: string) => {
        asked = selector;
        return [{ shadowRoot: { getAnimations: () => [inShadow] } }];
      }) as unknown as Document["querySelectorAll"],
    });
    expect(late.startTime).toBe(0);
    expect(inShadow.startTime).toBe(0);
    expect(asked).toContain("[data-spotlight-host]");
  });

  it("synchronizes every active spinner animation to the page timeline's zero", () => {
    const makeAnimation = (name: string | undefined, startTime: number, delay = 0) => ({
      ...(name ? { animationName: name } : {}),
      startTime,
      effect: { getTiming: () => ({ delay }) },
    });
    const late = makeAnimation(SPIN_ANIMATION, 12_345, 0);
    const delayed = makeAnimation(SPIN_ANIMATION, 9_999, -400);
    const aligned = makeAnimation(SPIN_ANIMATION, 0, 0);
    const paused = { ...makeAnimation(SPIN_ANIMATION, 8_000, 0), playState: "paused" };
    const other = makeAnimation("other-animation", 5_000, 0);
    const plain = makeAnimation(undefined, 7_000, 0);
    const shadowAnim = makeAnimation(SPIN_ANIMATION, 6_543, 0);
    const shadowHost = {
      shadowRoot: { getAnimations: () => [shadowAnim] as unknown as Animation[] },
    };
    alignSpinners({
      getAnimations: () => [late, delayed, aligned, paused, other, plain] as unknown as Animation[],
      querySelectorAll: () => [shadowHost] as unknown as NodeListOf<Element>,
    });
    expect(late.startTime).toBe(0);
    expect(delayed.startTime).toBe(400);
    expect(aligned.startTime).toBe(0);
    expect(shadowAnim.startTime).toBe(0);
    expect(paused.startTime).toBe(8_000);
    expect(other.startTime).toBe(5_000);
    expect(plain.startTime).toBe(7_000);
  });

  it("re-aligns spinners on animationstart and cleans up the listener", () => {
    const target = new EventTarget();
    const anim = {
      animationName: SPIN_ANIMATION,
      startTime: 4_200,
      effect: { getTiming: () => ({ delay: 0 }) },
    };
    const stop = watchSpinners({
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      getAnimations: () => [anim] as unknown as Animation[],
    });
    expect(anim.startTime).toBe(0);
    anim.startTime = 8_500;
    const otherEvent = Object.assign(new Event("animationstart"), { animationName: "other" });
    target.dispatchEvent(otherEvent);
    expect(anim.startTime).toBe(8_500);
    const matchEvent = Object.assign(new Event("animationstart"), {
      animationName: SPIN_ANIMATION,
    });
    target.dispatchEvent(matchEvent);
    expect(anim.startTime).toBe(0);
    stop();
    anim.startTime = 9_100;
    target.dispatchEvent(matchEvent);
    expect(anim.startTime).toBe(9_100);
  });

  it("observes data-working mutations, coalesces alignment frames, and disconnects on cleanup", () => {
    const target = new EventTarget();
    const anim = {
      animationName: SPIN_ANIMATION,
      startTime: 1_000,
      effect: { getTiming: () => ({ delay: 0 }) },
    };
    let observedCallback: (() => void) | undefined;
    let disconnected = false;
    const origObserver = globalThis.MutationObserver;
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    const pending = new Map<number, () => void>();
    let nextId = 1;
    const cancelled: number[] = [];
    globalThis.MutationObserver = class {
      constructor(cb: () => void) {
        observedCallback = cb;
      }
      observe() {}
      disconnect() {
        disconnected = true;
      }
      takeRecords() {
        return [];
      }
    } as unknown as typeof MutationObserver;
    globalThis.requestAnimationFrame = (cb) => {
      const id = nextId++;
      pending.set(id, () => cb(0));
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
      cancelled.push(id);
      pending.delete(id);
    };
    try {
      const stop = watchSpinners({
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        getAnimations: () => [anim] as unknown as Animation[],
        documentElement: {} as Element,
      });
      anim.startTime = 2_500;
      observedCallback?.();
      observedCallback?.();
      expect(pending.size).toBe(1);
      for (const fn of [...pending.values()]) fn();
      pending.clear();
      expect(anim.startTime).toBe(0);
      anim.startTime = 3_000;
      observedCallback?.();
      expect(pending.size).toBe(1);
      stop();
      expect(disconnected).toBe(true);
      expect(cancelled).toHaveLength(1);
      expect(anim.startTime).toBe(3_000);
    } finally {
      globalThis.MutationObserver = origObserver;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });
});
