/** Facts about one delivery. They travel beside the event, never inside it (KB-ARCH-013). */
export interface EventDelivery {
  /** False when the ledger append failed, so the event may be missing after a restart. */
  readonly persisted: boolean;
}

export interface EventStreamOptions<E> {
  append(event: E): Promise<void>;
  deliver(event: E, delivery: EventDelivery): void;
  /** Reports a failed append or a failing `deliver`; the stream keeps going either way. */
  onError(error: unknown, phase: "append" | "deliver"): void;
}

export interface EventStream<E> {
  /** Continues numbering after `lastSeq`, the highest sequence number already in the ledger. */
  resume(lastSeq: number): void;
  /** Numbers, appends and queues one event. Subscribers see it only after its append settles. */
  emit(build: (seq: number) => E): E;
  /** Resolves once every event emitted so far was delivered. Never rejects. */
  drain(): Promise<void>;
}

/**
 * One run's event stream: per-run sequence numbers, ledger before subscribers, and delivery in
 * emit order. Appends start at once so the store can batch them.
 */
export function createEventStream<E>(options: EventStreamOptions<E>): EventStream<E> {
  let seq = 0;
  let tail: Promise<void> = Promise.resolve();
  const report = (error: unknown, phase: "append" | "deliver") => {
    try {
      options.onError(error, phase);
    } catch {
      // A failing reporter must not break delivery order.
    }
  };
  return {
    resume(lastSeq) {
      seq = Math.max(seq, lastSeq);
    },
    emit(build) {
      seq += 1;
      const event = build(seq);
      let appended: Promise<boolean>;
      try {
        appended = options.append(event).then(
          () => true,
          (error: unknown) => {
            report(error, "append");
            return false;
          },
        );
      } catch (error) {
        report(error, "append");
        appended = Promise.resolve(false);
      }
      tail = tail.then(async () => {
        const persisted = await appended;
        try {
          options.deliver(event, { persisted });
        } catch (error) {
          report(error, "deliver");
        }
      });
      return event;
    },
    drain: () => tail,
  };
}
