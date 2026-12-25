import { Accordion, AccordionItem } from "@carbon/react";
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ApplicationClient } from "../bridge/index.js";
import type { RunEvent } from "../core/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { ErrorNotice } from "./error-notice.js";
import { type RecallTurn, recallHistory } from "./memory-recall-history.js";
import { RECALL_PAGE_SIZE, type RecallRecord, RecallRecords } from "./memory-recall-model.js";
import { Modal } from "./modal.js";

export interface RecallSource {
  owner: string;
  runId: string;
  events: readonly RunEvent[];
  loading?: boolean;
  error?: boolean;
  retry?(): void;
}

export function RecallMemory({ value, at }: { value: RecallRecord | undefined; at: string }) {
  if (!value) return <p role="status">Loading memory…</p>;
  if ("unavailable" in value) return <p>Memory unavailable.</p>;
  const { record, incomplete } = value.detail;
  const recalled = Date.parse(at);
  const updated = Date.parse(record.updatedAt);
  return (
    <>
      {Number.isFinite(recalled) && Number.isFinite(updated) ? (
        updated > recalled && <p className="memory-recall-meta">Changed since recall</p>
      ) : (
        <p className="memory-recall-meta">Recall time unavailable; changes since recall unknown.</p>
      )}
      <p className="memory-recall-text">{record.text}</p>
      <dl>
        <dt>Type</dt>
        <dd>{record.type}</dd>
        <dt>Scope</dt>
        <dd>{record.scope}</dd>
        <dt>Applies when</dt>
        <dd>{record.condition || "No conditions recorded."}</dd>
      </dl>
      <details>
        <summary>Evidence quotes</summary>
        {record.citations.map((citation) => (
          <blockquote key={`${citation.sourceId}:${citation.start}:${citation.end}`}>
            {citation.quote}
          </blockquote>
        ))}
        {incomplete && <p>Some source evidence is unavailable.</p>}
      </details>
    </>
  );
}

function count(ids: readonly unknown[]) {
  return `${ids.length} ${ids.length === 1 ? "memory" : "memories"}`;
}

/** Collapsed preview: the memory text quoted in a bubble, then its type. */
export function RecallBubble({
  value,
  onOpen,
}: {
  value: RecallRecord | undefined;
  onOpen(): void;
}) {
  if (!value)
    return (
      <p className="memory-recall-bubble" role="status">
        Loading memory…
      </p>
    );
  if ("unavailable" in value) return <p className="memory-recall-bubble">Memory unavailable.</p>;
  const { record } = value.detail;
  return (
    <button type="button" className="memory-recall-open" onClick={onOpen}>
      <span className="memory-recall-bubble">
        <q>{record.text}</q>
      </span>{" "}
      <span className="memory-recall-type">({record.type})</span>
    </button>
  );
}

export function RecallGroup({
  turn,
  records,
}: {
  turn: RecallTurn;
  records: ReadonlyMap<string, RecallRecord>;
}) {
  const [selected, setSelected] = useState<{ id: string; at: string } | null>(null);
  return (
    <AccordionItem
      className="memory-recall-turn"
      data-current={turn.current}
      aria-label={`Turn ${turn.turn}, ${count(turn.ids)}`}
      title={
        <span className="memory-recall-heading">
          <span>Turn {turn.turn}</span>
          {turn.current && <span className="memory-recall-badge">Current turn</span>}
          <span className="memory-recall-count">{count(turn.ids)}</span>
        </span>
      }
    >
      {turn.malformed && (
        <p role="status">Recall details are incomplete or malformed for this turn.</p>
      )}
      {!turn.ids.length && !turn.malformed && <p>No memories recalled for this turn.</p>}
      {turn.ids.length > 0 && (
        <ul className="memory-recall-records">
          {turn.ids.map(({ id, at }) => (
            <li className="memory-recall-record" key={id} data-memory-id={id}>
              <RecallBubble value={records.get(id)} onOpen={() => setSelected({ id, at })} />
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <Modal
          passive
          title="Recalled Memory"
          busy={false}
          className="memory-recall-dialog"
          onClose={() => setSelected(null)}
        >
          <RecallMemory value={records.get(selected.id)} at={selected.at} />
        </Modal>
      )}
    </AccordionItem>
  );
}

/** Mounted only for the selected, visible tab; owner keys prevent cross-chat state reuse. */
export function MemoryRecall({
  api,
  source,
  visible = true,
}: {
  api: ApplicationClient;
  source: RecallSource;
  /** False while the window is hidden: memory changes wait until it shows again. */
  visible?: boolean;
}) {
  const [model] = useState(() => new RecallRecords(api));
  const records = useSyncExternalStore(model.subscribe, model.snapshot, model.snapshot);
  const history = useMemo(
    () => recallHistory(source.events, source.runId),
    [source.events, source.runId],
  );
  const [before, setBefore] = useState<string | null>(null);
  const start = before
    ? Math.max(
        0,
        history.turns.findIndex((turn) => turn.key === before),
      )
    : 0;
  const turns = history.turns.slice(start, start + RECALL_PAGE_SIZE);
  const ids = JSON.stringify(turns.flatMap((turn) => turn.ids.map(({ id }) => id)));
  useLayoutEffect(() => () => model.stop(), [model]);
  useEffect(() => {
    void model.load(JSON.parse(ids) as string[]);
  }, [model, ids]);
  useLayoutEffect(() => {
    model.setHidden(!visible, JSON.parse(ids) as string[]);
  }, [model, visible, ids]);
  useLayoutEffect(
    () => api.onMemoryChanged(() => model.changed(JSON.parse(ids) as string[])),
    [api, model, ids],
  );
  const unavailable = [...records.values()].some((value) => "unavailable" in value);
  return (
    <section className="memory-recall" aria-label="Memory Recall">
      {source.loading && <p role="status">Loading recall history…</p>}
      {(source.error || unavailable) && (
        <ErrorNotice
          message={[
            source.error ? "Recall source history could not be read." : "",
            unavailable ? "Some recalled memories are unavailable." : "",
          ]
            .filter(Boolean)
            .join(" ")}
          action={{
            label: "Retry",
            onClick: () => {
              source.retry?.();
              void model.load(JSON.parse(ids) as string[], true);
            },
          }}
        />
      )}
      {!source.loading && !source.error && !turns.length && <p>None.</p>}
      {turns.length > 0 && (
        <Accordion className="memory-recall-turns">
          {turns.map((turn) => (
            <RecallGroup key={turn.key} turn={turn} records={records} />
          ))}
        </Accordion>
      )}
      <nav className="memory-recall-pager" aria-label="Recall turns">
        {start > 0 && (
          <AppButton
            type="button"
            onClick={() =>
              setBefore(
                start <= RECALL_PAGE_SIZE
                  ? null
                  : (history.turns[start - RECALL_PAGE_SIZE]?.key ?? null),
              )
            }
          >
            Newer turns
          </AppButton>
        )}
        {start + RECALL_PAGE_SIZE < history.turns.length && (
          <AppButton
            type="button"
            onClick={() => setBefore(history.turns[start + RECALL_PAGE_SIZE]?.key ?? null)}
          >
            Older turns
          </AppButton>
        )}
      </nav>
    </section>
  );
}
