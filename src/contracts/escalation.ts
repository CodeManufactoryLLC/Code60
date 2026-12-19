import { z } from "zod";
import { ownerAddressSchema } from "./owner.js";

/** Saved history entries kept per escalation; the chain itself has at most three steps. */
export const ESCALATION_HISTORY_LIMIT = 8;

const isoSchema = z.iso.datetime({ offset: true });

const entrySchema = z.strictObject({
  holder: ownerAddressSchema.nullable(),
  at: isoSchema,
  why: z.enum(["start", "unreachable", "timeout"]),
});

/**
 * An escalation as workflow records and Factory tasks save it (REQ-4.1): which single step of
 * its chain holds an item now. `src/core/escalation.ts` moves it; a person holder (`null`) has no
 * `movesAt`.
 */
export const escalationSchema = z
  .strictObject({
    itemId: z.string().min(1).max(256),
    holder: ownerAddressSchema.nullable(),
    since: isoSchema,
    movesAt: isoSchema.nullable(),
    delivered: z.boolean(),
    history: z.array(entrySchema).min(1).max(ESCALATION_HISTORY_LIMIT),
  })
  .refine((e) => (e.holder === null) === (e.movesAt === null), {
    message: "An escalation moves on only while an owner holds it",
  });

export type SavedEscalation = z.infer<typeof escalationSchema>;
