import { AgentStartError, type Agents } from "../../agents/index.js";
import type { Clock } from "./clock.js";
import { inheritHelperLedger } from "./one-shot.js";
import { openSession, SessionStartTimeoutError } from "./sessions.js";

/**
 * The start deadline of every start the fallback makes after the first: the one retry on the
 * same provider and each start on a later provider. The first start keeps its caller's deadline.
 */
export const FALLBACK_START_TIMEOUT_MS = 60_000;

/** Longest reason, in characters, a fallback notice or error quotes. */
const REASON_LIMIT = 200;

/**
 * Why a session could not start, when it counts as "can't connect": the provider needs signing
 * in, refused over a rate limit, usage limit or quota, could not be spawned or open its session, or took too
 * long to start. Anything else, cancellation included, is not.
 */
export type StartFailure = "sign-in" | "quota" | "spawn" | "timeout";

/** Refusals over money or allowance; starting again does not help with these. */
const QUOTA_REFUSAL =
  /(?:rate|usage)[ _-]?limit|too many requests|\b429\b|quota|budget|\bcredits?\b|billing|insufficient (funds|balance)/i;

/** Classifies a start failure, or returns undefined when it is not a failure to connect. */
export function startFailure(error: unknown, aborted = false): StartFailure | undefined {
  if (aborted) return undefined;
  if (error instanceof SessionStartTimeoutError) return "timeout";
  if (!(error instanceof AgentStartError) || error.restoreUnavailable) return undefined;
  if (error.message === "agent start cancelled") return undefined;
  if (error.authRequired) return "sign-in";
  if (QUOTA_REFUSAL.test(`${error.message}\n${error.detail ?? ""}`)) return "quota";
  return "spawn";
}

/** Only a spawn failure or a start that took too long is worth one more try on the same provider. */
const retriesOnce = (failure: StartFailure): boolean =>
  failure === "spawn" || failure === "timeout";

/**
 * A provider's start error as a short reason a person reads. The text comes from the provider, so
 * it is treated as untrusted: control characters and line breaks are removed and it is bounded.
 */
export function startFailureReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes.
  const flat = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");
  const text = flat
    .replace(/\s+/g, " ")
    .replace(/[\s.]+$/, "")
    .trim();
  if (!text) return "the agent did not start";
  return text.length > REASON_LIMIT ? `${text.slice(0, REASON_LIMIT - 1)}…` : text;
}

/** What one failed provider is reported with. */
export interface StartFailureRecord {
  provider: string;
  reason: string;
}

/** Every provider in the order failed to start; nothing more is tried. */
export class AllProvidersFailedError extends Error {
  override name = "AllProvidersFailedError";
  constructor(
    readonly failures: readonly StartFailureRecord[],
    displayName: (provider: string) => string = (provider) => provider,
    cause?: unknown,
  ) {
    super(allProvidersFailedMessage(failures, displayName), { cause });
  }
}

/** The single error a person sees when no provider in the order could start. */
function allProvidersFailedMessage(
  failures: readonly StartFailureRecord[],
  displayName: (provider: string) => string,
): string {
  const list = failures.map((item) => `${displayName(item.provider)} (${item.reason})`).join(", ");
  return `Could not connect any provider: ${list}.`;
}

/** The notice shown in the conversation after a start fell back to another provider. */
export function fallbackNotice(from: string, to: string, reason: string): string {
  return `Switched provider from ${from} to ${to} because ${from} could not connect: ${reason}.`;
}

/**
 * The providers a start may fall back to: the saved order of verified providers, starting after
 * the one that failed and going round once. `tried` holds every provider this start already used.
 */
export function nextProvider(
  order: readonly string[],
  failed: string,
  tried: ReadonlySet<string>,
): string | undefined {
  const at = order.indexOf(failed);
  const rotated = at === -1 ? order : [...order.slice(at + 1), ...order.slice(0, at)];
  return rotated.find((id) => !tried.has(id));
}

export interface FallbackAttempt {
  /** The provider this attempt starts. */
  provider: string;
  /** The deadline for this attempt; undefined for the first start, which keeps its own. */
  deadlineMs?: number;
}

export interface StartWithFallbackOptions<T> {
  /** The provider the conversation or worker is on. */
  first: string;
  /** The saved order of verified providers, read when the first provider fails. */
  order: () => readonly string[];
  /** Starts a session on `attempt.provider`. Rejects with the start error. */
  attempt: (attempt: FallbackAttempt) => Promise<T>;
  /** True once the caller cancelled; a cancelled start never falls back. */
  aborted?: () => boolean;
  /** Display names, for the all-failed error. */
  displayName?: (provider: string) => string;
}

export interface StartedWithFallback<T> {
  value: T;
  provider: string;
  /** The providers that failed before `provider` started, in the order they were tried. */
  failures: StartFailureRecord[];
}

/**
 * Starts a session, falling back through the saved provider order when the start cannot connect.
 * A spawn failure or start timeout is tried once more on the same provider; a sign-in or quota
 * refusal is not. One pass: each provider is tried at most once per start, and when all fail the
 * call rejects with one `AllProvidersFailedError`. An error that is not a failure to connect, or a
 * failure of the only provider, rejects with the original error.
 */
export async function startWithFallback<T>(
  options: StartWithFallbackOptions<T>,
): Promise<StartedWithFallback<T>> {
  const aborted = options.aborted ?? (() => false);
  const tried = new Set<string>();
  const failures: StartFailureRecord[] = [];
  let provider = options.first;
  let deadlineMs: number | undefined;
  let lastError: unknown;
  for (;;) {
    tried.add(provider);
    let error: unknown;
    try {
      return {
        value: await options.attempt({
          provider,
          ...(deadlineMs === undefined ? {} : { deadlineMs }),
        }),
        provider,
        failures,
      };
    } catch (caught) {
      error = caught;
    }
    let failure = startFailure(error, aborted());
    if (failure === undefined) throw error;
    if (retriesOnce(failure)) {
      try {
        return {
          value: await options.attempt({ provider, deadlineMs: FALLBACK_START_TIMEOUT_MS }),
          provider,
          failures,
        };
      } catch (caught) {
        error = caught;
      }
      failure = startFailure(error, aborted());
      if (failure === undefined) throw error;
    }
    failures.push({ provider, reason: startFailureReason(error) });
    lastError = error;
    const next = nextProvider(options.order(), provider, tried);
    if (next === undefined) {
      if (failures.length === 1) throw lastError;
      throw new AllProvidersFailedError(failures, options.displayName, lastError);
    }
    provider = next;
    deadlineMs = FALLBACK_START_TIMEOUT_MS;
  }
}

/** `agents` with a start deadline of `timeoutMs`; a late start rejects as a start timeout. */
export function startDeadlineAgents(agents: Agents, clock: Clock, timeoutMs: number): Agents {
  const bounded: Agents = {
    start: (spec, signal) =>
      openSession(agents, spec, {
        clock,
        startTimeoutMs: timeoutMs,
        ...(signal ? { signal } : {}),
      }),
  };
  inheritHelperLedger(agents, bounded);
  return bounded;
}
