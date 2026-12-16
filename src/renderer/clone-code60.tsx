import { useEffect, useRef, useState } from "react";
import type { ApplicationClient, CloneCode60Status } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { pageDefinitions } from "./navigation.js";
import { PageTitle } from "./page-title.js";

const STATE_LABELS: Record<CloneCode60Status["state"], string> = {
  unavailable: "Unavailable",
  ready: "Ready to clone",
  cloning: "Cloning…",
  cloned: "Cloned",
  blocked: "Blocked",
  failed: "Clone failed",
};

export function CloneCode60Page({ api, visible }: { api: ApplicationClient; visible: boolean }) {
  const [status, setStatus] = useState<CloneCode60Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const state = status?.state;
  const polling = status === null || state === "cloning";
  useEffect(() => {
    if (!visible || !api.cloneCode60 || (!polling && !busy)) return;
    const current = ++generation.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = await api.cloneCode60?.({ action: "status" });
        if (generation.current !== current || !next) return;
        setStatus(next);
        if (next.state !== "cloning") return;
      } catch {
        if (generation.current !== current) return;
        setError("Could not read Clone Code60 status. Reopen this page to retry.");
        return;
      }
      timer = setTimeout(() => void poll(), 1_000);
    };
    void poll();
    return () => {
      generation.current++;
      clearTimeout(timer);
    };
  }, [api, visible, polling, busy]);
  const clone = async () => {
    if (busy || !api.cloneCode60) return;
    setBusy(true);
    setError("");
    try {
      setStatus(await api.cloneCode60({ action: "clone" }));
    } catch (cause) {
      setError(errorMessage(cause, "Code60 could not be cloned."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main
      className="web-server-page clone-code60-page"
      aria-label={pageDefinitions["clone-code60"].label}
    >
      <PageTitle page="clone-code60" />
      <CloneCode60Controls status={status} busy={busy} error={error} onClone={() => void clone()} />
    </main>
  );
}

export function CloneCode60Controls({
  status,
  busy,
  error,
  onClone,
}: {
  status: CloneCode60Status | null;
  busy: boolean;
  error: string;
  onClone: () => void;
}) {
  const state = status?.state;
  const canClone = (state === "ready" || state === "failed") && !busy;
  const done = state === "cloned" && !busy;
  return (
    <section
      className="settings-group web-server-controls clone-code60-controls"
      aria-label="Clone Code60"
    >
      {done ? (
        <p role="status" className="clone-code60-done">
          <span>Done</span>
          <Icon name="checkmark" />
        </p>
      ) : (
        <p role="status">{!status ? "Loading…" : STATE_LABELS[busy ? "cloning" : status.state]}</p>
      )}
      {status?.destination && (
        <p>
          Destination: <code>{status.destination}</code>
        </p>
      )}
      {state === "failed" && status?.message && <p>{status.message}</p>}
      {state === "failed" && status?.detail && (
        <pre className="clone-code60-detail">{status.detail}</pre>
      )}
      {error && <ErrorNotice message={error} />}
      {(state === "ready" || state === "failed" || busy) && (
        <div>
          <AppButton type="button" disabled={!canClone} onClick={onClone}>
            {state === "failed" ? "Retry clone" : "Clone Code60"}
          </AppButton>
        </div>
      )}
    </section>
  );
}
