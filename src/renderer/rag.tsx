import { useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  RAG_QUERY_LIMIT,
  type RagResults,
  type RagStatus,
} from "../bridge/index.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { pageDefinitions } from "./navigation.js";
import { SettingsCard, SettingsHeader } from "./settings-layout.js";

export function RagPage({
  api,
  database,
  databaseEpoch,
}: {
  api: Pick<
    ApplicationClient,
    "ragStatus" | "onRagStatus" | "rebuildRag" | "retrieveRag" | "cancelRag" | "clearRag"
  >;
  database: string | null;
  databaseEpoch: number | undefined;
}) {
  const [status, setStatus] = useState<RagStatus>();
  const [text, setText] = useState("");
  const [results, setResults] = useState<RagResults>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const alive = useRef(true);
  const current = useRef<string | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    const apply = (next: RagStatus) => {
      if (alive.current)
        setStatus((previous) =>
          !previous || next.revision >= previous.revision ? next : previous,
        );
    };
    const dispose = api.onRagStatus(apply);
    void api
      .ragStatus()
      .then(apply)
      .catch(() => {
        if (alive.current) setError("RAG status is unavailable. Reload the application to retry.");
      });
    return () => {
      alive.current = false;
      dispose();
      if (current.current) void api.cancelRag(current.current).catch(() => {});
    };
  }, [api]);
  const databaseKey = status?.databaseKey;
  const busy = pending || !!status?.operation;
  async function run(action: "build" | "retrieve" | "clear") {
    if (!databaseKey || busy) return;
    if (action === "retrieve" && text.length > RAG_QUERY_LIMIT) {
      setError(`RAG queries support at most ${RAG_QUERY_LIMIT.toLocaleString()} characters.`);
      return;
    }
    const requestId = randomId();
    current.current = requestId;
    setPending(true);
    setError("");
    try {
      const identity = { databaseKey, requestId, databaseEpoch };
      if (action === "retrieve") {
        const next = await api.retrieveRag({ ...identity, text });
        if (alive.current && current.current === requestId && next.databaseKey === databaseKey)
          setResults(next);
      } else if (action === "build") {
        await api.rebuildRag(identity);
        if (alive.current) setResults(undefined);
      } else {
        const cleared = await api.clearRag(identity);
        if (alive.current && cleared) setResults(undefined);
      }
    } catch (cause) {
      if (alive.current && current.current === requestId)
        setError(errorMessage(cause, "Could not complete the retrieval test."));
    } finally {
      if (alive.current && current.current === requestId) {
        current.current = undefined;
        setPending(false);
      }
    }
  }
  return (
    <main className="rag-page" aria-label={pageDefinitions.rag.label}>
      <SettingsHeader
        page="rag"
        tip="This is a manual snapshot of project and legacy orchestration chats and worker conversations in the connected database, including archived chats and registered projects. The application-owned Relay is independent of this database and is not indexed. New messages are included only when you rebuild. Retrieval returns matching text, not generated answers. Scores are cosine similarities, not confidence percentages."
        actions={[
          {
            id: "rag-0",
            label: status?.index ? "Rebuild index" : "Index conversations",
            run: () => void run("build"),
            disabled: !database || !databaseKey || busy,
          },
          ...(busy
            ? [
                {
                  id: "rag-1",
                  label: "Cancel",
                  run: () => {
                    const id = status?.operation?.requestId ?? current.current;
                    if (id)
                      void api
                        .cancelRag(id)
                        .catch(() => setError("Cancellation failed. Try again."));
                  },
                },
              ]
            : []),
          {
            id: "rag-2",
            label: "Clear index",
            danger: true,
            run: () => void run("clear"),
            disabled: !database || !databaseKey || busy,
          },
        ]}
      ></SettingsHeader>
      <SettingsCard>
        <dl className="rag-summary">
          <div>
            <dt>Bundled model</dt>
            <dd>{status?.model ?? "Jina Embeddings v2 Base Code (INT8, CPU)"}</dd>
          </div>
          <div>
            <dt>Last successful build</dt>
            <dd>{status?.index ? formatDateTime(status.index.builtAt) : "Not indexed"}</dd>
          </div>
          <div>
            <dt>Conversations / chunks</dt>
            <dd>
              {status?.index ? `${status.index.conversations} / ${status.index.chunks}` : "0 / 0"}
            </dd>
          </div>
        </dl>
        <div role="status">
          {status?.operation
            ? `${status.operation.phase}: ${status.operation.completed}${status.operation.total ? ` / ${status.operation.total}` : ""}`
            : !database
              ? "Connect to a database to use RAG."
              : ""}
        </div>
        {(error || status?.error) && <ErrorNotice message={error || status?.error} />}
      </SettingsCard>
      <SettingsCard title="Retrieve chunks">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run("retrieve");
          }}
        >
          <div className="rag-query">
            <CarbonTextInput
              className="rag-query-input"
              id="rag-message"
              aria-label="Retrieval query"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <AppButton type="submit" disabled={!database || !status?.index || busy || !text.trim()}>
              Retrieve
            </AppButton>
          </div>
        </form>
      </SettingsCard>
      {results && (
        <section aria-label="Retrieved chunks">
          {results.hits.length === 0 && <p>No indexed chunks.</p>}
          <ol className="rag-results">
            {results.hits.map((hit) => (
              <li key={JSON.stringify([results.generation, hit.source, hit.message, hit.start])}>
                <h3>{hit.source.title}</h3>
                <div className="rag-metadata">
                  <span>Similarity {hit.score.toFixed(4)}</span>
                  <span>
                    {hit.source.conversation}, {hit.source.runId}
                  </span>
                  {hit.source.project && <span>Project: {hit.source.project}</span>}
                  <span>
                    {hit.role}, {formatDateTime(hit.at)}
                  </span>
                </div>
                <pre>{hit.text}</pre>
              </li>
            ))}
          </ol>
        </section>
      )}
    </main>
  );
}
