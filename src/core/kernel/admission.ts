/**
 * K6: admission (KB-ARCH-013 section 2.2). At most `limit` admitted entries run at the same
 * time; the others wait in the order they were added.
 */
interface AdmissionEntry {
  /** Asked when the entry reaches the front. False drops it without using a place. */
  ready(): boolean;
  /** Starts the work. The entry holds its place until the returned promise settles. */
  run(): Promise<unknown>;
}

interface Admission {
  /** Adds an entry to the end of the queue and returns the function that withdraws it. */
  add(entry: AdmissionEntry): () => void;
  /** Admits waiting entries while places are free. Nothing is admitted before the first call. */
  pump(): void;
  /** Stops admitting. Entries already admitted keep running. */
  close(): void;
  /** How many admitted entries are running. */
  readonly active: number;
  /** How many entries are waiting. */
  readonly waiting: number;
}

export function createAdmission(limit: number): Admission {
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error("The admission limit must be a positive integer.");
  const queue: AdmissionEntry[] = [];
  let active = 0;
  let closed = false;
  const pump = () => {
    while (!closed && active < limit && queue.length > 0) {
      const entry = queue.shift() as AdmissionEntry;
      if (!entry.ready()) continue;
      active += 1;
      const free = () => {
        active -= 1;
        pump();
      };
      let done: Promise<unknown>;
      try {
        done = entry.run();
      } catch (error) {
        done = Promise.reject(error);
      }
      // A failed entry gives its place back like any other.
      void done.then(free, free);
    }
  };
  return {
    add(entry) {
      queue.push(entry);
      return () => {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
      };
    },
    pump,
    close() {
      closed = true;
    },
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
  };
}
