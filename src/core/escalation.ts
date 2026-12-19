import { z } from "zod";
import {
  nextStep,
  type OwnerAddress,
  type OwnerKind,
  ownerAddressSchema,
  parseOwner,
} from "../contracts/index.js";

/**
 * Escalation: which single step of one chain holds an item that needs an answer (REQ-4.1).
 *
 * The chain is the recorded owner, then the owner's owner (`nextStep`), then the person. The
 * owner never changes; only the holder moves. This module is pure: callers pass the clock and a
 * reachability check, save the result, deliver once to a new holder, and remove the escalation
 * when the item is settled.
 */

/** Minutes each step holds an item before it moves on (REQ-4.7). The person has no limit. */
export const ESCALATION_LIMITS = {
  /** A spec's Work Owner: matches the 10-minute decision window of SEC-2.3.3. */
  workOwnerMinutes: 10,
  /** The chat run that started the work. */
  chatMinutes: 10,
  /** A Custom Assistant. */
  assistantMinutes: 10,
  /** Relay: the same window as the Supervisor's Relay briefs (`DEBUG_LIMITS.relayMinutes`). */
  relayMinutes: 20,
  /** Saved history entries kept per escalation; the chain itself has at most three steps. */
  history: 8,
} as const;

const STEP_MINUTES: Record<OwnerKind, number> = {
  spec: ESCALATION_LIMITS.workOwnerMinutes,
  chat: ESCALATION_LIMITS.chatMinutes,
  assistant: ESCALATION_LIMITS.assistantMinutes,
  relay: ESCALATION_LIMITS.relayMinutes,
};

/**
 * Whether a holder can take the item now. `unreachable` covers an owner that does not exist, a
 * project that is not open, a provider that cannot be used, a person's Stop and a turn limit
 * (REQ-4.4). `busy` (in a turn, or with other work first) counts as reachable: the item waits for
 * the step's time limit.
 */
export type Reachability = "reachable" | "busy" | "unreachable";

type EscalationReason = "start" | "unreachable" | "timeout";

interface EscalationEntry {
  /** `null` is the person. */
  holder: OwnerAddress | null;
  at: string;
  why: EscalationReason;
}

export interface Escalation {
  /** `${workflowId}:${questionId}` or `spec:${specId}:attention`. */
  itemId: string;
  /** `null` is the person. */
  holder: OwnerAddress | null;
  /** When the holder got the item. */
  since: string;
  /** When the item moves to the next step; `null` once the person holds it. */
  movesAt: string | null;
  /** Whether the current holder has been sent the item. Reset on every move. */
  delivered: boolean;
  history: EscalationEntry[];
}

export interface EscalationContext {
  now: Date;
  reachable(address: OwnerAddress): Reachability;
}

const isoSchema = z.iso.datetime({ offset: true });

const entrySchema = z.strictObject({
  holder: ownerAddressSchema.nullable(),
  at: isoSchema,
  why: z.enum(["start", "unreachable", "timeout"]),
});

/** The saved shape, for workflow records and Factory tasks. A person holder has no `movesAt`. */
export const escalationSchema = z
  .strictObject({
    itemId: z.string().min(1).max(256),
    holder: ownerAddressSchema.nullable(),
    since: isoSchema,
    movesAt: isoSchema.nullable(),
    delivered: z.boolean(),
    history: z.array(entrySchema).min(1).max(ESCALATION_LIMITS.history),
  })
  .refine((e) => (e.holder === null) === (e.movesAt === null), {
    message: "An escalation moves on only while an owner holds it",
  });

/** When an item given to `holder` at `at` moves on, or `null` for the person. */
function movesAtFor(holder: OwnerAddress | null, at: Date): string | null {
  if (holder === null) return null;
  return new Date(at.getTime() + STEP_MINUTES[parseOwner(holder).kind] * 60_000).toISOString();
}

/** Begins an item at its recorded owner, or at the person when it has none (REQ-3.1). */
export function startEscalation(itemId: string, owner: OwnerAddress | null, now: Date): Escalation {
  const at = now.toISOString();
  return {
    itemId,
    holder: owner,
    since: at,
    movesAt: movesAtFor(owner, now),
    delivered: false,
    history: [{ holder: owner, at, why: "start" }],
  };
}

/**
 * Moves the item along its chain as far as the saved state and the clock require. An unreachable
 * holder hands it on at once; a reachable or busy one keeps it until `movesAt`. There is exactly
 * one holder at all times (REQ-4.3), and the person is never passed (REQ-4.6). Returns the same
 * object when nothing changes.
 */
export function step(e: Escalation, ctx: EscalationContext): Escalation {
  let current = e;
  while (current.holder !== null) {
    const holder: OwnerAddress = current.holder;
    const why: EscalationReason | null =
      ctx.reachable(holder) === "unreachable"
        ? "unreachable"
        : current.movesAt !== null && ctx.now.getTime() >= Date.parse(current.movesAt)
          ? "timeout"
          : null;
    if (why === null) break;
    current = moveTo(current, nextStep(holder), ctx.now, why);
  }
  return current;
}

/** Records that the current holder has been sent the item, so it is delivered only once. */
export function markDelivered(e: Escalation): Escalation {
  return e.delivered ? e : { ...e, delivered: true };
}

/**
 * Settling (answered, withdrawn, no longer needed) ends the chain (REQ-4.5): callers replace the
 * saved escalation with this result and drop any delivery still waiting for an earlier holder.
 */
export function settle(_e: Escalation): null {
  return null;
}

/** Whether the person holds the item, so it belongs in the Inbox until it is settled. */
export function atPerson(e: Escalation): boolean {
  return e.holder === null;
}

function moveTo(
  e: Escalation,
  holder: OwnerAddress | null,
  now: Date,
  why: EscalationReason,
): Escalation {
  const at = now.toISOString();
  return {
    itemId: e.itemId,
    holder,
    since: at,
    movesAt: movesAtFor(holder, now),
    delivered: false,
    history: [...e.history, { holder, at, why }].slice(-ESCALATION_LIMITS.history),
  };
}
