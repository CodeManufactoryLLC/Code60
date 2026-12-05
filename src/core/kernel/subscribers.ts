import { devTelemetry } from "../../platform/index.js";

/** Subscribers to kernel events and notices (KB-ARCH-013 section 2.6). */
export interface Fanout<A extends unknown[]> {
  /** Adds a listener and returns the function that removes it. */
  add(listener: (...args: A) => unknown): () => void;
  /**
   * Calls every listener in the order added. A listener that throws, or returns a promise that
   * rejects, is reported to `onError` and never stops the caller or the other listeners.
   */
  publish(...args: A): void;
}

/**
 * Isolated fan-out. Execution code publishes through it so that a failing subscriber cannot
 * change what the kernel does. `onError` itself is guarded, so a failing reporter is ignored.
 */
export function createFanout<A extends unknown[]>(onError: (error: unknown) => void): Fanout<A> {
  const listeners = new Set<(...args: A) => unknown>();
  const report = (error: unknown) => {
    devTelemetry().error("kernel.subscriber_failed", error);
    try {
      onError(error);
    } catch {
      // Reporting must never disrupt delivery either.
    }
  };
  return {
    add(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(...args) {
      for (const listener of listeners) {
        try {
          const result = listener(...args);
          if (result instanceof Promise) result.catch(report);
        } catch (error) {
          report(error);
        }
      }
    },
  };
}
