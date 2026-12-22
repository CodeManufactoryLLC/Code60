import { z } from "zod";
import { PLUGIN_IDS, type PluginId, parseValue } from "../../contracts/index.js";
import { FACTORY_METHODS } from "./factory.js";
import type { PluginMethod } from "./method.js";
import { SPECS_METHODS } from "./specs.js";
import { TASKS_METHODS } from "./tasks.js";
import { WORKSTREAMS_METHODS } from "./workstreams.js";

export * from "./factory.js";
export type { PluginProjectRequest } from "./project.js";
export * from "./specs.js";
export * from "./tasks.js";
export * from "./workstreams.js";

// biome-ignore lint/suspicious/noExplicitAny: the table holds methods of every input and output type.
type AnyMethod = PluginMethod<any, any, any>;

/** Every plugin's methods, keyed by plugin id. */
const PLUGIN_METHODS = {
  tasks: TASKS_METHODS,
  specs: SPECS_METHODS,
  factory: FACTORY_METHODS,
  workstreams: WORKSTREAMS_METHODS,
} as const satisfies Record<PluginId, Record<string, AnyMethod>>;

export type PluginMethodName<P extends PluginId> = keyof (typeof PLUGIN_METHODS)[P] & string;
type Method<P extends PluginId, M extends PluginMethodName<P>> = (typeof PLUGIN_METHODS)[P][M];
/** What the browser sends to method `M` of plugin `P`. */
export type PluginInput<P extends PluginId, M extends PluginMethodName<P>> =
  Method<P, M> extends PluginMethod<infer Accepts, unknown, unknown> ? Accepts : never;
/** What the plugin host's handler for method `M` of plugin `P` receives after parsing. */
export type PluginParsed<P extends PluginId, M extends PluginMethodName<P>> =
  Method<P, M> extends PluginMethod<unknown, infer Parsed, unknown> ? Parsed : never;
/** What method `M` of plugin `P` resolves with. */
export type PluginResult<P extends PluginId, M extends PluginMethodName<P>> =
  Method<P, M> extends PluginMethod<unknown, unknown, infer Output> ? Output : never;

export interface PluginCall {
  plugin: PluginId;
  method: string;
  input?: unknown;
}

const callSchema = z
  .strictObject({
    plugin: z.enum(PLUGIN_IDS as [PluginId, ...PluginId[]]),
    method: z.string().min(1).max(64),
    input: z.unknown(),
  })
  .refine((call) => Object.hasOwn(PLUGIN_METHODS[call.plugin], call.method), "Unknown method");

/** Checks the plugin and method names; the plugin host parses `input` with the method's schema. */
export const parsePluginCall = (value: unknown): PluginCall => parseValue(callSchema, value);

/** The method definition a parsed call names. */
export function pluginMethodOf(call: PluginCall): AnyMethod {
  const methods: Readonly<Record<string, AnyMethod>> = PLUGIN_METHODS[call.plugin];
  const method = methods[call.method];
  if (!method) throw new Error("Unknown method");
  return method;
}
