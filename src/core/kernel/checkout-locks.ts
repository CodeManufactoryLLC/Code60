import { resolve } from "node:path";
import { containedPath, hostPlatform } from "../../platform/index.js";

/**
 * K6: the per-checkout writer lock (KB-ARCH-013 section 2.2). One holder at a time writes to a
 * checkout. A lock on a directory also covers checkouts nested inside it and the ones that
 * contain it. It serializes writers in this process; other processes are kept out by the
 * callers' filesystem locks.
 */
interface CheckoutLocks {
  /** Waits for every earlier holder of an overlapping checkout, then holds until released. */
  acquire(checkouts: readonly string[]): Promise<() => void>;
  /** Runs `work` while holding the lock. A failed earlier holder never blocks a later one. */
  run<T>(checkouts: readonly string[], work: () => Promise<T>): Promise<T>;
}

export function createCheckoutLocks(): CheckoutLocks {
  const holders = new Set<{ roots: string[]; done: Promise<unknown> }>();
  const run = <T>(checkouts: readonly string[], work: () => Promise<T>): Promise<T> => {
    const roots = [...new Set(checkouts.map((path) => hostPlatform().pathKey(resolve(path))))];
    const earlier = [...holders].filter((holder) =>
      holder.roots.some((a) => roots.some((b) => containedPath(a, b) || containedPath(b, a))),
    );
    const done = Promise.all(earlier.map((holder) => holder.done.catch(() => {}))).then(work);
    const holder = { roots, done };
    holders.add(holder);
    return done.finally(() => holders.delete(holder));
  };
  return {
    run,
    acquire(checkouts) {
      return new Promise((acquired) => {
        void run(checkouts, () => new Promise<void>((release) => acquired(release)));
      });
    },
  };
}

/** The writer locks of this process: every writer of a checkout must share one registry. */
export const checkoutLocks: CheckoutLocks = createCheckoutLocks();
