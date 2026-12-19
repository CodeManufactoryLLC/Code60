import { describe, expect, it } from "vitest";
import { DEBUG_LIMITS, type OwnerAddress } from "../contracts/index.js";
import {
  atPerson,
  ESCALATION_LIMITS,
  type Escalation,
  escalationSchema,
  markDelivered,
  type Reachability,
  settle,
  startEscalation,
  step,
} from "./escalation.js";

const SPEC: OwnerAddress = "spec:3f2a8c1e-5b4d-4e6f-9a7b-1c2d3e4f5a6b";
const T0 = new Date("2026-12-18T14:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const iso = (minutes: number) => at(minutes).toISOString();

function ctx(minutes: number, states: Partial<Record<OwnerAddress, Reachability>> = {}) {
  const asked: OwnerAddress[] = [];
  return {
    asked,
    now: at(minutes),
    reachable(address: OwnerAddress): Reachability {
      asked.push(address);
      return states[address] ?? "reachable";
    },
  };
}

describe("escalation chain", () => {
  it("starts at the owner with that step's time limit", () => {
    const e = startEscalation("wf-1:q-1", SPEC, T0);
    expect(e).toEqual({
      itemId: "wf-1:q-1",
      holder: SPEC,
      since: iso(0),
      movesAt: iso(ESCALATION_LIMITS.workOwnerMinutes),
      delivered: false,
      history: [{ holder: SPEC, at: iso(0), why: "start" }],
    });
  });

  it("starts at the person when there is no owner", () => {
    const e = startEscalation("wf-1:q-1", null, T0);
    expect(e.holder).toBeNull();
    expect(e.movesAt).toBeNull();
    expect(atPerson(e)).toBe(true);
  });

  it("runs Work Owner, then Relay, then the person, one holder at a time", () => {
    let e = markDelivered(startEscalation("wf-1:q-1", SPEC, T0));
    expect(step(e, ctx(9))).toBe(e);

    e = step(e, ctx(10));
    expect(e.holder).toBe("relay");
    expect(e.delivered).toBe(false);
    expect(e.since).toBe(iso(10));
    expect(e.movesAt).toBe(iso(10 + ESCALATION_LIMITS.relayMinutes));

    e = markDelivered(e);
    expect(step(e, ctx(29))).toBe(e);
    e = step(e, ctx(30));
    expect(e.holder).toBeNull();
    expect(e.movesAt).toBeNull();
    expect(e.history.map((h) => [h.holder, h.why])).toEqual([
      [SPEC, "start"],
      ["relay", "timeout"],
      [null, "timeout"],
    ]);
  });

  it.each([
    ["relay" as OwnerAddress],
    ["assistant:helper" as OwnerAddress],
    ["chat:run-7" as OwnerAddress],
  ])("goes from %s straight to the person", (owner) => {
    const e = startEscalation("wf-1:q-1", owner, T0);
    const limit = owner === "relay" ? ESCALATION_LIMITS.relayMinutes : 10;
    expect(e.movesAt).toBe(iso(limit));
    expect(step(e, ctx(limit)).holder).toBeNull();
  });

  it("keeps the Relay window in line with the Supervisor's", () => {
    expect(ESCALATION_LIMITS.relayMinutes).toBe(DEBUG_LIMITS.relayMinutes);
    expect(ESCALATION_LIMITS.workOwnerMinutes).toBe(10);
    expect(ESCALATION_LIMITS.chatMinutes).toBe(10);
  });

  // Each cause (owner missing, project closed, provider unusable, a person's Stop, a turn limit)
  // reaches step() as the same `unreachable` answer, so one case per holder covers them all.
  it("moves on at once from an unreachable owner, without waiting for the limit", () => {
    const e = step(startEscalation("wf-1:q-1", SPEC, T0), ctx(1, { [SPEC]: "unreachable" }));
    expect(e.holder).toBe("relay");
    expect(e.since).toBe(iso(1));
    expect(e.movesAt).toBe(iso(1 + ESCALATION_LIMITS.relayMinutes));
    expect(e.history.at(-1)).toEqual({ holder: "relay", at: iso(1), why: "unreachable" });
  });

  it("skips every unreachable step and stops at the person", () => {
    const c = ctx(0, { [SPEC]: "unreachable", relay: "unreachable" });
    const e = step(startEscalation("wf-1:q-1", SPEC, T0), c);
    expect(e.holder).toBeNull();
    expect(c.asked).toEqual([SPEC, "relay"]);
    expect(e.history.map((h) => h.why)).toEqual(["start", "unreachable", "unreachable"]);
  });

  it("lets a busy owner keep the item until its time limit", () => {
    const e = startEscalation("wf-1:q-1", SPEC, T0);
    expect(step(e, ctx(5, { [SPEC]: "busy" }))).toBe(e);
    expect(step(e, ctx(10, { [SPEC]: "busy" })).holder).toBe("relay");
  });

  it("never moves past the person and never asks about the person", () => {
    const c = ctx(10_000);
    const e = startEscalation("wf-1:q-1", null, T0);
    expect(step(e, c)).toBe(e);
    expect(c.asked).toEqual([]);
  });

  it("gives a holder a full window after a long pause instead of skipping it", () => {
    const e = step(startEscalation("wf-1:q-1", SPEC, T0), ctx(120));
    expect(e.holder).toBe("relay");
    expect(e.movesAt).toBe(iso(120 + ESCALATION_LIMITS.relayMinutes));
  });

  it("ends the chain when the item is settled", () => {
    expect(settle(startEscalation("wf-1:q-1", SPEC, T0))).toBeNull();
  });

  it("resumes from saved state after a restart", () => {
    const saved = JSON.parse(
      JSON.stringify(markDelivered(step(startEscalation("wf-1:q-1", SPEC, T0), ctx(10)))),
    );
    const restored = escalationSchema.parse(saved) as Escalation;
    expect(restored.holder).toBe("relay");
    expect(restored.delivered).toBe(true);
    expect(step(restored, ctx(15))).toBe(restored);
    expect(step(restored, ctx(30)).holder).toBeNull();
  });

  it("rejects saved state that cannot happen", () => {
    const e = startEscalation("wf-1:q-1", SPEC, T0);
    expect(escalationSchema.safeParse({ ...e, movesAt: null }).success).toBe(false);
    expect(escalationSchema.safeParse({ ...e, holder: null }).success).toBe(false);
    expect(escalationSchema.safeParse({ ...e, holder: "person" }).success).toBe(false);
    expect(escalationSchema.safeParse({ ...e, history: [] }).success).toBe(false);
    expect(escalationSchema.safeParse({ ...e, extra: 1 }).success).toBe(false);
  });

  it("marks delivery once and resets it on every move", () => {
    const e = markDelivered(startEscalation("wf-1:q-1", SPEC, T0));
    expect(markDelivered(e)).toBe(e);
    expect(step(e, ctx(10)).delivered).toBe(false);
  });
});
