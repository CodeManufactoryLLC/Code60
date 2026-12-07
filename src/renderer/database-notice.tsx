import type { DatabaseMode } from "../bridge/index.js";
import { DatabaseActions } from "./database-actions.js";
import { Icon } from "./icons.js";

export function DatabaseNotice({
  busy,
  error,
  onConnect,
}: {
  busy: boolean;
  error?: string | null | undefined;
  onConnect(mode: DatabaseMode): void;
}) {
  return (
    <section className="database-notice" role="status" aria-label="Database connection required">
      <Icon name="warning--alt" />
      <div>
        <h2>No database connected</h2>
        {error && <p>{error}</p>}
      </div>
      <DatabaseActions disabled={busy} onConnect={onConnect} />
    </section>
  );
}
