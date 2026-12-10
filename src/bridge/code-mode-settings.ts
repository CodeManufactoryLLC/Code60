import { z } from "zod";
import { logInputSchema, parseValue } from "../contracts/index.js";

z.config({ jitless: true });
const provider = logInputSchema.shape.provider.unwrap();
// Only providers turned off are saved, so a provider with no entry follows the matrix.
const off = z.partialRecord(provider, z.literal(true));
const action = z.strictObject({ provider, off: z.boolean() });

/** Providers whose sessions the person turned Code Mode off for. */
export type CodeModeOff = z.infer<typeof off>;
export type CodeModeOffAction = z.infer<typeof action>;
export const parseCodeModeOff = (value: unknown) => parseValue(off, value);
export const parseCodeModeOffAction = (value: unknown) => parseValue(action, value);
