import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type {
  ApplicationClient,
  MemoryAction,
  MemoryDetail,
  MemorySettings,
  MemorySnapshot,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { Select as CarbonSelect } from "./carbon/fields.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { Textarea as CarbonTextArea } from "./carbon/textarea.js";
import { formatDateTime } from "./date-format.js";
import { EntityMetadataCard, type EntityMetadataField } from "./entity-metadata-card.js";
import { ModalActions } from "./modal.js";
import { ControlDescription } from "./overlays.js";
import { RefreshAction } from "./refresh-action.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

type Api = Pick<ApplicationClient, "memorySnapshot" | "memoryAction" | "onMemoryChanged">;

export function MemoryPage({
  api,
  active = true,
  onManage,
}: {
  api: Api;
  active?: boolean;
  onManage(): void;
}) {
  const helpId = useId();
  const [snapshot, setSnapshot] = useState<MemorySnapshot>();
  const [optimistic, setOptimistic] = useState<MemorySettings>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const inFlight = useRef(false);
  const alive = useRef(false);
  const generation = useRef(0);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    if (!active) return;
    generation.current++;
    alive.current = true;
    let disposed = false;
    let running = false;
    let dirty = false;
    const read = async () => {
      if (running) {
        dirty = true;
        return;
      }
      running = true;
      try {
        do {
          dirty = false;
          const next = await api.memorySnapshot();
          if (disposed) return;
          setSnapshot(next);
          setLastCheckedAt(Date.now());
        } while (dirty);
      } catch {
        if (!disposed) setError("Memory settings are unavailable. Refresh to try again.");
      } finally {
        running = false;
      }
    };
    refresh.current = () => {
      void read();
    };
    const off = api.onMemoryChanged(refresh.current);
    void read();
    return () => {
      disposed = true;
      generation.current++;
      alive.current = false;
      refresh.current = () => {};
      off();
    };
  }, [api, active]);
  async function action(value: MemoryAction) {
    if (inFlight.current) return;
    inFlight.current = true;
    const current = generation.current;
    setBusy(true);
    if (value.type === "configure") setOptimistic(value.settings);
    setError("");
    try {
      const accepted = await api.memoryAction(value);
      if (accepted && value.type === "configure" && alive.current && current === generation.current)
        setSnapshot((old) => (old ? { ...old, settings: value.settings } : old));
    } catch {
      if (alive.current && current === generation.current)
        setError("The change could not be confirmed. Refresh to check the saved settings.");
    } finally {
      inFlight.current = false;
      setOptimistic(undefined);
      setBusy(false);
      if (alive.current) {
        refresh.current();
      }
    }
  }
  const settings = optimistic ?? snapshot?.settings;
  const configure = (change: Partial<MemorySettings>) => {
    if (settings) void action({ type: "configure", settings: { ...settings, ...change } });
  };
  return (
    <section className="settings-section memory-page" aria-label="Memory">
      <SettingsHeader
        page="memory"
        actionBarItems={
          <RefreshAction
            lastCheckedAt={lastCheckedAt}
            disabled={busy}
            onRefresh={() => {
              setError("");
              refresh.current();
            }}
          />
        }
      >
        <span className="sr-only" id={helpId}>
          When on, Code60 learns useful information from conversations and uses relevant saved
          memories across Relay, project chats and workers. Memories, embeddings and search stay
          local. Creating memories sends conversation excerpts to your verified provider and may
          incur usage. Secret filtering is best effort, not a privacy guarantee. Memory never grants
          permissions or task authority. Automatic conversation handoffs are separate and may
          summarize the current conversation even when Memory is off.
        </span>
      </SettingsHeader>
      {error && (
        <div role="alert" className="error-banner">
          {error}
        </div>
      )}
      {snapshot?.warning && <div role="status">{snapshot.warning}</div>}
      {!settings ? (
        <div role="status">Loading memory settings…</div>
      ) : (
        <>
          <SettingsCard title="Memory">
            <div className="settings-row">
              <CarbonSwitch
                labelText={<>Memory</>}
                aria-describedby={helpId}
                checked={settings.enabled}
                disabled={busy}
                onChange={(checked) => configure({ enabled: checked })}
              />
            </div>
            {!settings.enabled && (
              <div className="settings-row" role="status">
                Memory is off. Saved memories and ordinary transcripts are kept. Information already
                supplied to an active conversation cannot be withdrawn.
              </div>
            )}
          </SettingsCard>
          <SettingsCard title="Saved memories">
            <div className="settings-row">
              <span>
                <span>{snapshot?.count ?? 0} memories</span>{" "}
                <ControlDescription>
                  Memories stay within their conversation or project unless you explicitly share
                  them across projects. Manage memories to inspect evidence, edit, pin, resolve
                  conflicts, share or delete records. Turning Memory off does not delete them.
                </ControlDescription>
              </span>
              <AppButton type="button" onClick={onManage}>
                Manage memories
              </AppButton>
            </div>
            {snapshot?.indexFailed && settings.enabled && (
              <div className="settings-row">
                <span>Semantic search needs repair. Keyword recall remains available.</span>
                <AppButton
                  type="button"
                  disabled={busy}
                  onClick={() => void action({ type: "reindex" })}
                >
                  Repair search
                </AppButton>
              </div>
            )}
          </SettingsCard>
          <SettingsCard title="Retention">
            <div className="settings-row">
              <span>
                <label htmlFor="memory-retention">
                  Automatically delete unpinned memories after
                </label>{" "}
                <ControlDescription id="memory-retention-tip">
                  Deletes unpinned memories based on their creation date, including derived search
                  and revision data. Pinned memories and evidence needed by retained memories are
                  kept. Original transcripts are never deleted. Shortening retention requires
                  confirmation.
                </ControlDescription>
              </span>
              <CarbonSelect
                id="memory-retention"
                aria-describedby="memory-retention-tip"
                value={settings.retentionDays}
                disabled={busy}
                onChange={(event) =>
                  configure({
                    retentionDays: Number(event.target.value) as MemorySettings["retentionDays"],
                  })
                }
              >
                <option value={0}>Never</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={365}>1 year</option>
              </CarbonSelect>
            </div>
          </SettingsCard>
        </>
      )}
    </section>
  );
}

const titleCase = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).replaceAll("-", " ");
function formatTime(value: string | null, empty = "Never"): string {
  return formatDateTime(value, { empty, invalid: "Unknown" });
}
const speaker = (role: "human" | "assistant") => (role === "human" ? "You" : "Agent");

/** Source text with each cited quote marked, rendered as React text only. */
function CitedText({
  text,
  citations,
}: {
  text: string;
  citations: MemoryDetail["record"]["citations"];
}) {
  const ranges = citations
    .filter((c) => c.start >= 0 && c.end > c.start && text.slice(c.start, c.end) === c.quote)
    .sort((a, b) => a.start - b.start);
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { start, end } of ranges) {
    if (end <= at) continue;
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<mark key={`${start}:${end}`}>{text.slice(Math.max(at, start), end)}</mark>);
    at = end;
  }
  parts.push(text.slice(at));
  return <pre className="memory-source-text">{parts}</pre>;
}

export function MemoryInspector({
  detail,
  busy,
  names,
  onAction,
  onClose,
}: {
  detail: MemoryDetail;
  busy: boolean;
  names?: Pick<MemorySnapshot, "projects" | "conversations"> | undefined;
  onClose?(): void;
  onAction(action: MemoryAction): void;
}) {
  const m = detail.record;
  const [text, setText] = useState(m.text);
  const [pinned, setPinned] = useState(m.pinned);
  const identity = { id: m.id, revision: m.revision };
  const changed = text !== m.text || pinned !== m.pinned;
  const project = m.projectId
    ? (names?.projects.find((p) => p.id === m.projectId)?.label ?? "Unknown project")
    : "None";
  const conversation =
    names?.conversations.find((c) => c.id === m.conversationId)?.label ?? "Unknown conversation";
  const sources = new Map(detail.sources.map((source) => [source.id, source]));
  const stateTone =
    m.state === "active"
      ? ("accent" as const)
      : m.state === "disputed" || m.state === "stale" || m.state === "forgotten"
        ? ("danger" as const)
        : ("default" as const);
  const metadataFields: (EntityMetadataField | false)[] = [
    { label: "State", value: titleCase(m.state), tone: stateTone },
    { label: "Type", value: titleCase(m.type) },
    { label: "Scope", value: titleCase(m.scope) },
    { label: "Evidence", value: titleCase(m.evidence) },
    m.correction && { label: "Correction", value: "Yes" },
    m.pinned && { label: "Pinned", value: "Yes" },
    { label: "Subject", value: m.subject },
    {
      label: "Project",
      value: project.split(/[\\/]/).filter(Boolean).pop() ?? project,
      title: project,
    },
    { label: "Conversation", value: conversation },
    { label: "Happened", value: formatTime(m.eventAt, "Unknown") },
    { label: "Created", value: formatTime(m.createdAt) },
    m.updatedAt !== m.createdAt && { label: "Updated", value: formatTime(m.updatedAt) },
    { label: "Last recalled", value: formatTime(m.lastUsedAt) },
    { label: "Generated by", value: m.provider || "Unknown" },
    { label: "Revision", value: String(m.revision) },
  ];
  return (
    <div className="memory-inspector">
      <EntityMetadataCard label="Memory attributes" fields={metadataFields} />
      <div className="memory-edit">
        <CarbonTextArea
          labelText={
            <>
              <span className="field-label">Memory text</span>
            </>
          }
          aria-label="Memory text"
          maxLength={2000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {m.condition && (
        <p className="memory-condition">
          <span className="field-label">Applies when</span>
          {m.condition}
        </p>
      )}
      <section className="memory-section" aria-label="Evidence">
        <h3>Evidence</h3>
        {detail.incomplete && (
          <p className="memory-muted" role="status">
            Some source messages are unavailable or were forgotten.
          </p>
        )}
        {m.citations.map((c) => {
          const source = sources.get(c.sourceId);
          return (
            <figure className="memory-citation" key={`${c.sourceId}:${c.start}:${c.end}`}>
              <blockquote>{c.quote}</blockquote>
              <figcaption>
                {source
                  ? `${speaker(source.role)}, ${formatTime(source.at, "Unknown")}`
                  : "Source unavailable"}
              </figcaption>
            </figure>
          );
        })}
        {detail.sources.length > 0 && (
          <details className="memory-disclosure">
            <summary>Source messages ({detail.sources.length})</summary>
            {detail.sources.map((s) => (
              <article className="memory-source" key={s.id}>
                <h4>
                  {speaker(s.role)}, {formatTime(s.at, "Unknown")}
                </h4>
                <CitedText
                  text={s.text}
                  citations={m.citations.filter((c) => c.sourceId === s.id)}
                />
              </article>
            ))}
          </details>
        )}
      </section>
      {detail.revisions.length > 0 && (
        <details className="memory-disclosure">
          <summary>Revision history ({detail.revisions.length})</summary>
          <ol className="memory-revisions" reversed>
            {[...detail.revisions]
              .sort((a, b) => b.revision - a.revision)
              .map((r) => (
                <li key={r.revision}>
                  <h4>
                    Revision {r.revision}
                    {r.revision === m.revision ? " (current)" : ""}, {formatTime(r.at, "Unknown")}
                  </h4>
                  <p>{r.text}</p>
                </li>
              ))}
          </ol>
        </details>
      )}
      <div className="memory-actions">
        <AppButton
          type="button"
          className="danger-text"
          disabled={busy}
          onClick={() => onAction({ type: "forget", ...identity })}
        >
          Forget
        </AppButton>
        <span className="memory-actions-end">
          <span className="memory-pin">
            <div>
              <CarbonCheckbox
                labelText={<>Pinned</>}
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
              />
            </div>
            <ControlDescription>
              Pinned memories are never replaced automatically.
            </ControlDescription>
          </span>
          {m.state === "disputed" && (
            <AppButton
              type="button"
              disabled={busy}
              onClick={() => onAction({ type: "resolve", ...identity })}
            >
              Keep and pin this claim
            </AppButton>
          )}
          <AppButton
            type="button"
            disabled={busy || m.scope === "global"}
            onClick={() => onAction({ type: "promote", ...identity })}
          >
            Promote to global
          </AppButton>
          <ModalActions>
            {onClose && (
              <AppButton variant="secondary" disabled={busy} onClick={onClose}>
                Cancel
              </AppButton>
            )}
            <AppButton
              type="button"
              className="primary"
              disabled={busy || !changed || !text.trim()}
              onClick={() => onAction({ type: "edit", ...identity, text, pinned })}
            >
              Save changes
            </AppButton>
          </ModalActions>
        </span>
      </div>
    </div>
  );
}
