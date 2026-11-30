import { useEffect, useRef, useState } from "react";
import type { ApplicationClient, CloneCode60Status } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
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
      setError(cause instanceof Error ? cause.message : "Code60 could not be cloned.");
    } finally {
      setBusy(false);
    }
  };
  const canClone = (state === "ready" || state === "failed") && !busy;
  return (
    <main
      className="web-server-page clone-code60-page"
      aria-label={pageDefinitions["clone-code60"].label}
    >
      <PageTitle page="clone-code60" />
      <section className="settings-group web-server-controls" aria-label="Clone Code60">
        <p role="status">{!status ? "Loading…" : STATE_LABELS[busy ? "cloning" : status.state]}</p>
        {status && (
          <p>
            Source: <code>{status.repositoryUrl}</code>
          </p>
        )}
        {status?.destination && (
          <p>
            Destination: <code>{status.destination}</code>
          </p>
        )}
        {status?.message && <p>{status.message}</p>}
        {error && <p role="alert">{error}</p>}
        {(state === "ready" || state === "failed" || busy) && (
          <div>
            <AppButton type="button" disabled={!canClone} onClick={() => void clone()}>
              {state === "failed" ? "Retry clone" : "Clone Code60"}
            </AppButton>
          </div>
        )}
      </section>
      <section className="web-server-help" aria-label="Help">
        <h2>Help</h2>
        <p>
          Clones the Code60 source into the first writable workspace root of the Code60 container so
          you can open it as a project and develop on it. Code60 asks before it downloads anything
          and never overwrites an existing folder.
        </p>
        <p>
          After cloning, open the destination folder from the workspace chooser. Git credentials are
          not used; the clone reads the public repository over HTTPS.
        </p>
      </section>
    </main>
  );
}
