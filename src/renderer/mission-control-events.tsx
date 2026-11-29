import { type CSSProperties, useMemo, useState } from "react";
import type { MissionControlEventKind, MissionControlEventRecord } from "../bridge/index.js";

type EventStreamFilter = "all" | "tool_call" | "thought" | "acp_payload" | "turns";

const FILTER_OPTIONS: readonly { id: EventStreamFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "tool_call", label: "Tool calls" },
  { id: "thought", label: "Thoughts" },
  { id: "acp_payload", label: "ACP" },
  { id: "turns", label: "Turns" },
];

const EVENT_DISPLAY: Record<MissionControlEventKind, { label: string; color: string }> = {
  tool_call: { label: "Tool call", color: "var(--mc-series-tool-calls, #ff832b)" },
  thought: { label: "Thought", color: "var(--mc-series-thoughts, #1192e8)" },
  acp_payload: { label: "ACP payload", color: "var(--mc-series-acp-payloads, #9f1853)" },
  turn_started: { label: "Turn started", color: "var(--mc-series-turns-started, #005d5d)" },
  turn_ended: { label: "Turn ended", color: "var(--mc-series-turns-ended, #b28600)" },
};

const EVENT_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

function matchesFilter(kind: MissionControlEventKind, filter: EventStreamFilter): boolean {
  if (filter === "all") return true;
  if (filter === "turns") return kind === "turn_started" || kind === "turn_ended";
  return kind === filter;
}

function formatEventSource(event: MissionControlEventRecord): string {
  const parts = [event.agent, event.surface].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export function MissionControlEventStream({
  events,
  paused,
}: {
  events: readonly MissionControlEventRecord[];
  paused: boolean;
}) {
  const [filter, setFilter] = useState<EventStreamFilter>("all");

  const filteredEvents = useMemo(
    () => (filter === "all" ? events : events.filter((event) => matchesFilter(event.kind, filter))),
    [events, filter],
  );

  return (
    <section
      className="mission-control-events-pane"
      aria-label="Live event stream"
      data-paused={paused ? "true" : "false"}
    >
      <div className="mission-control-events-header">
        <span className="mission-control-events-title">Events</span>
        <fieldset className="mission-control-events-filters" aria-label="Filter events">
          {FILTER_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className="mission-control-events-filter"
              aria-pressed={filter === option.id}
              onClick={() => setFilter(option.id)}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>

      <div className="mission-control-events-body">
        {filteredEvents.length === 0 ? (
          <div className="mission-control-events-empty">
            {events.length === 0 ? "Waiting for live events…" : "No matching events."}
          </div>
        ) : (
          <table className="mission-control-events-table">
            <thead>
              <tr>
                <th scope="col" className="mission-control-events-col-time">
                  Time
                </th>
                <th scope="col" className="mission-control-events-col-type">
                  Event
                </th>
                <th scope="col" className="mission-control-events-col-source">
                  Source
                </th>
                <th scope="col" className="mission-control-events-col-details">
                  Details
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredEvents.map((event) => {
                const display = EVENT_DISPLAY[event.kind];
                const source = formatEventSource(event);
                return (
                  <tr
                    key={event.id}
                    className="mission-control-event-row"
                    data-event-kind={event.kind}
                  >
                    <td className="mission-control-events-col-time">
                      {EVENT_TIME_FORMAT.format(new Date(event.atMs))}
                    </td>
                    <td className="mission-control-events-col-type">
                      <span className="mission-control-event-type">
                        <span
                          className="mission-control-swatch"
                          style={{ "--mc-swatch-color": display.color } as CSSProperties}
                          aria-hidden="true"
                        />
                        <span>{display.label}</span>
                      </span>
                    </td>
                    <td className="mission-control-events-col-source" title={source}>
                      {source}
                    </td>
                    <td className="mission-control-events-col-details" title={event.summary}>
                      {event.summary}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
