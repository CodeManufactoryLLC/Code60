import { useEffect, useState } from "react";
import type { FactorySpecTokens } from "../../../bridge/index.js";
import { ErrorNotice, errorMessage, Modal } from "../../kit.js";
import type { FactoryApi } from "./factory-api.js";
import type { LineRow } from "./factory-line.js";
import {
  exactTokens,
  LINE_TOKENS_REFRESH_MS,
  lineTokens,
  SPEC_TOKENS_REFRESH_MS,
  sameLineTokens,
  sameSpecTokens,
  stageRows,
} from "./factory-tokens.js";

/**
 * Every spec's tokens, read when the line reads again (`key`) and every `LINE_TOKENS_REFRESH_MS`
 * while it is shown. Undefined until the first read; a failed read keeps what was shown, and so
 * does an unchanged one, so a poll re-renders the Factory page only when a total moved.
 */
export function useLineTokens(
  api: Pick<FactoryApi, "tokens">,
  databaseEpoch: number | undefined,
  key: string | undefined,
): ReadonlyMap<string, number> | undefined {
  const [tokens, setTokens] = useState<ReadonlyMap<string, number>>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names every input of the read.
  useEffect(() => {
    if (databaseEpoch === undefined) return;
    let live = true;
    const read = () =>
      api.tokens({ databaseEpoch }).then(
        (value) => {
          if (!live) return;
          const next = lineTokens(value);
          setTokens((shown) => (sameLineTokens(shown, next) ? shown : next));
        },
        () => {},
      );
    void read();
    const timer = setInterval(() => void read(), LINE_TOKENS_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, databaseEpoch, key]);
  return tokens;
}

type Read =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; value: FactorySpecTokens };

/** One spec's tokens by stage in a dialog, read again every `SPEC_TOKENS_REFRESH_MS`. */
export function FactoryTokens({
  api,
  databaseEpoch,
  row,
  onClose,
}: {
  api: Pick<FactoryApi, "specTokens">;
  databaseEpoch: number;
  row: LineRow;
  onClose(): void;
}) {
  const [read, setRead] = useState<Read>({ state: "loading" });
  const key = `${row.projectId}:${row.task.id}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: key names the row's identity.
  useEffect(() => {
    let live = true;
    setRead({ state: "loading" });
    const load = () =>
      api.specTokens({ databaseEpoch, projectId: row.projectId, taskId: row.task.id }).then(
        (value) =>
          live &&
          setRead((shown) =>
            // An unchanged read keeps the numbers shown, so the dialog does not re-render.
            shown.state === "ready" && sameSpecTokens(shown.value, value)
              ? shown
              : { state: "ready", value },
          ),
        (cause: unknown) =>
          live &&
          setRead((shown) =>
            // A later read that fails keeps the numbers already shown.
            shown.state === "ready"
              ? shown
              : {
                  state: "failed",
                  error: `Could not read the spec's tokens. ${errorMessage(cause, "Try again.")}`,
                },
          ),
      );
    void load();
    const timer = setInterval(() => void load(), SPEC_TOKENS_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, databaseEpoch, key]);
  return (
    <Modal
      title={`${row.project}: ${row.title}`}
      busy={false}
      passive
      size="sm"
      className="factory-tokens-modal"
      closeLabel="Close"
      onClose={onClose}
    >
      {read.state === "loading" && <p className="empty">Reading the spec's tokens…</p>}
      {read.state === "failed" && <ErrorNotice message={read.error} />}
      {read.state === "ready" && <TokenTable value={read.value} />}
    </Modal>
  );
}

/** Each stage with tokens and the total, or a line saying none were spent. */
export function TokenTable({ value }: { value: FactorySpecTokens }) {
  if (value.stages.length === 0) return <p className="empty">No tokens spent yet.</p>;
  return (
    <table className="factory-tokens-table">
      <thead>
        <tr>
          <th scope="col">Stage</th>
          <th scope="col">Estimated tokens</th>
        </tr>
      </thead>
      <tbody>
        {stageRows(value).map(({ stage, tokens }) => (
          <tr key={stage}>
            <th scope="row">{stage}</th>
            <td>{tokens}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td>{exactTokens(value.totalTokens)}</td>
        </tr>
      </tfoot>
    </table>
  );
}
