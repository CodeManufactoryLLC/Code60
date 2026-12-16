import type { FactoryReviewStream } from "../../../bridge/index.js";

interface Stream {
  readonly epoch: number | undefined;
  text: string;
  truncated: boolean;
}

/** One review's stream while it runs: `append` takes the reviewer's text, `close` drops it. */
export interface OpenReviewStream {
  append(chunk: string): void;
  close(): void;
}

/**
 * What the Factory's reviewer has written so far, per task, while its review runs. Memory only:
 * no run record and nothing on disk, so after a restart only the verdict remains. Each stream
 * keeps its latest `limit` characters. A dropped stream takes no more text, so a review a person
 * stopped shows nothing more, as its verdict counts for nothing (SEC-2.3.7).
 */
export class FactoryReviewStreams {
  private readonly streams = new Map<string, Stream>();

  constructor(private readonly limit: number) {}

  /** Starts the stream of the review of `taskId`, replacing any older one. */
  open(project: string, taskId: string, epoch: number | undefined): OpenReviewStream {
    const id = key(project, taskId);
    const stream: Stream = { epoch, text: "", truncated: false };
    this.streams.set(id, stream);
    return {
      append: (chunk) => {
        if (this.streams.get(id) !== stream) return;
        const text = stream.text + chunk;
        if (text.length > this.limit) {
          stream.text = text.slice(-this.limit);
          stream.truncated = true;
        } else stream.text = text;
      },
      close: () => {
        if (this.streams.get(id) === stream) this.streams.delete(id);
      },
    };
  }

  /** The stream of `taskId`'s running review, when it belongs to database `epoch`; else null. */
  read(project: string, taskId: string, epoch: number | undefined): FactoryReviewStream {
    const stream = this.streams.get(key(project, taskId));
    if (!stream || stream.epoch !== epoch) return null;
    return { text: stream.text, truncated: stream.truncated };
  }

  drop(project: string, taskId: string): void {
    this.streams.delete(key(project, taskId));
  }

  /** Drops every stream of `project`, as when its Factory is turned off. */
  dropProject(project: string): void {
    for (const id of [...this.streams.keys()])
      if (id.startsWith(`${project}\0`)) this.streams.delete(id);
  }
}

const key = (project: string, taskId: string) => `${project}\0${taskId}`;
