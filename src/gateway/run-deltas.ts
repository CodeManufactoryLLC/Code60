import { randomUUID } from "node:crypto";
import {
  type DetailFrame,
  encodeDetailRead,
  encodeDetailUpdate,
  encodeSnapshotRead,
  encodeSnapshotUpdate,
  RunDeltaEncoder,
  type Snapshot,
} from "../bridge/index.js";

/** More project views than the application allows subscriptions, so eviction is exceptional. */
const DETAIL_ENCODERS = 256;

/**
 * Run-list encoders of the controlling browser's event stream. A replaced or evicted encoder
 * asks its receiver to reread, so their lifetimes need not follow subscriptions exactly.
 */
export class RunDeltaStreams {
  private readonly summary: RunDeltaEncoder;
  private readonly details = new Map<string, RunDeltaEncoder>();

  constructor(private readonly budget: number) {
    this.summary = new RunDeltaEncoder(randomUUID(), budget);
  }

  readSummary(snapshot: Snapshot): Snapshot {
    return encodeSnapshotRead(this.summary, snapshot);
  }

  readDetail(frame: DetailFrame): DetailFrame {
    return this.projectDetail(frame)
      ? encodeDetailRead(this.detail(frame.subscriptionId), frame)
      : frame;
  }

  /** Rewrites the live frames that carry run lists; every other event passes through. */
  live(event: string, value: unknown): unknown {
    if (event === "update") return encodeSnapshotUpdate(this.summary, value as Snapshot);
    if (event !== "detail") return value;
    const frame = value as DetailFrame;
    if (frame.closed) this.details.delete(frame.subscriptionId);
    return this.projectDetail(frame)
      ? encodeDetailUpdate(this.detail(frame.subscriptionId), frame)
      : frame;
  }

  release(subscriptionId: string): void {
    this.details.delete(subscriptionId);
  }

  clearDetails(): void {
    this.details.clear();
  }

  private projectDetail(frame: DetailFrame): boolean {
    return !frame.closed && frame.payload.kind === "project";
  }

  private detail(subscriptionId: string): RunDeltaEncoder {
    let encoder = this.details.get(subscriptionId);
    if (!encoder) {
      const oldest = this.details.keys().next();
      if (this.details.size >= DETAIL_ENCODERS && !oldest.done) this.details.delete(oldest.value);
      encoder = new RunDeltaEncoder(randomUUID(), this.budget);
      this.details.set(subscriptionId, encoder);
    }
    return encoder;
  }
}
