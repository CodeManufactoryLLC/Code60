import type { z } from "zod";

/**
 * One method a plugin answers through `plugin-call`. `parse` validates what the browser sends;
 * `result` validates what the plugin host returns before it leaves the backend.
 */
export interface PluginMethod<Accepts, Parsed, Output> {
  readonly parse: (value: unknown) => Parsed;
  readonly result: z.ZodType<Output>;
  /** Type only: what the browser sends, when it differs from the parsed value. */
  readonly accepts?: Accepts;
}

/** `Accepts` defaults to the parsed type; name it when the browser may omit defaulted fields. */
export function pluginMethod<Parsed, Output, Accepts = Parsed>(
  parse: (value: unknown) => Parsed,
  result: z.ZodType<Output>,
): PluginMethod<Accepts, Parsed, Output> {
  return { parse, result };
}
