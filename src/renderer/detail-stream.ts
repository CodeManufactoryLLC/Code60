import {
  type ApplicationClient,
  type DetailFrame,
  type DetailPayload,
  type DetailRequest,
  detailScopeKey,
  expandDetail,
  type RunDeltaBase,
  type SequencedEvent,
} from "../bridge/index.js";
import { startSnapshotStream } from "./snapshot-stream.js";

function mergeEvents(
  previous: SequencedEvent[],
  next: SequencedEvent[],
  after: number,
): SequencedEvent[] {
  return [...previous, ...next.filter((entry) => entry.revision > after)];
}
function rewound(previous: DetailFrame, frame: DetailFrame): boolean {
  return (
    !previous.closed &&
    !frame.closed &&
    previous.payload.kind === "conversation" &&
    frame.payload.kind === "conversation" &&
    (previous.payload.chat.rewindRevision ?? 0) !== (frame.payload.chat.rewindRevision ?? 0)
  );
}
/** Run lists as the server last sent them, kept beside the merged frame they produced. */
const runBases = new WeakMap<DetailFrame, RunDeltaBase>();
const runBase = (frame: DetailFrame | undefined) => (frame ? runBases.get(frame) : undefined);
function withRunBase(frame: DetailFrame, base: RunDeltaBase | undefined): DetailFrame {
  if (base) runBases.set(frame, base);
  return frame;
}
export function mergeDetailFrame(
  previous: DetailFrame | undefined,
  wire: DetailFrame,
): DetailFrame {
  if (previous && wire.revision <= previous.revision) return previous;
  const expanded = expandDetail(runBase(previous), wire);
  // The stream rereads on a gap before merging, so only a superseded frame reaches this.
  if (typeof expanded === "string") return previous ?? wire;
  return withRunBase(liveEventsOnly(mergeExpandedFrame(previous, expanded.frame)), expanded.base);
}
/**
 * A project frame keeps only the events of its live runs. A finished run's transcript is read
 * from its saved log when a page shows it, so streamed events need not outlive the run.
 */
function liveEventsOnly(frame: DetailFrame): DetailFrame {
  if (frame.closed || frame.payload.kind !== "project") return frame;
  const live = new Set(frame.payload.liveIds);
  const events = frame.payload.events.filter((entry) => live.has(entry.event.runId));
  return events.length === frame.payload.events.length
    ? frame
    : { ...frame, payload: { ...frame.payload, events } };
}
function mergeExpandedFrame(previous: DetailFrame | undefined, frame: DetailFrame): DetailFrame {
  if (
    frame.closed ||
    !previous ||
    previous.closed ||
    frame.previousRevision === null ||
    rewound(previous, frame)
  )
    return frame;
  const before = previous.payload;
  const next = frame.payload;
  let payload: DetailPayload = next;
  if (before.kind === "conversation" && next.kind === "conversation" && next.chat.kind !== "relay")
    payload = {
      ...next,
      chat: {
        ...next.chat,
        events: mergeEvents(before.chat.events, next.chat.events, previous.revision),
      },
    };
  if (before.kind === "project" && next.kind === "project")
    payload = { ...next, events: mergeEvents(before.events, next.events, previous.revision) };
  return { ...frame, payload };
}

/** Each view subscribes before reading and owns an independent revision sequence. */
export function startDetailStream(
  api: Pick<
    ApplicationClient,
    "onDetails" | "subscribeDetails" | "readDetails" | "unsubscribeDetails"
  > &
    Partial<Pick<ApplicationClient, "subscribe">>,
  request: DetailRequest,
  publish: (frame: DetailFrame) => void,
  fail: (message: string) => void,
): () => void {
  let current: DetailFrame | undefined;
  let connected: Promise<void> | undefined;
  let active = true;
  let terminal: DetailFrame | undefined;
  let desiredRevision = 0;
  const key = detailScopeKey(request.scope);
  const matches = (frame: DetailFrame) =>
    frame.subscriptionId === request.subscriptionId && detailScopeKey(frame.scope) === key;
  return startSnapshotStream({
    stale: (frame) => !frame.closed && frame.revision < desiredRevision,
    ...(api.subscribe
      ? {
          resynchronize: (refresh: () => void) =>
            api.subscribe?.((summary) => {
              const revision = summary.detailRevisions?.[request.subscriptionId];
              if (revision === undefined || revision <= desiredRevision) return;
              desiredRevision = revision;
              if (!current || revision > current.revision) refresh();
            }) ?? (() => {}),
        }
      : {}),
    subscribe: (receive) => {
      const off = api.onDetails((frame) => {
        if (!matches(frame)) return;
        if (frame.closed) terminal = frame;
        receive(frame);
      });
      return () => {
        active = false;
        off();
        void connected
          ?.then(() => api.unsubscribeDetails({ subscriptionId: request.subscriptionId }))
          .catch(() => {});
      };
    },
    read: async () => {
      let subscribing = false;
      if (!connected) {
        subscribing = true;
        connected = api.subscribeDetails(request);
      }
      try {
        await connected;
        if (!active) throw new Error("This detail view was disposed");
        const frame = await api.readDetails(request);
        if (!matches(frame)) throw new Error("The detail response addressed another owner");
        return frame;
      } catch (cause) {
        if (subscribing) connected = undefined;
        if (terminal) return terminal;
        throw cause;
      }
    },
    current: () => current,
    merge: mergeDetailFrame,
    hasGap: (previous, frame) =>
      !frame.closed &&
      frame.revision > previous.revision &&
      ((frame.previousRevision !== null &&
        (frame.previousRevision > previous.revision || rewound(previous, frame))) ||
        expandDetail(runBase(previous), frame) === "gap"),
    publish: (frame) => {
      if (frame === current) return;
      current = frame;
      publish(frame);
    },
    fail,
  });
}
