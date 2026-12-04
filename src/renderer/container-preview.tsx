import { useCallback, useEffect, useRef, useState } from "react";
import type { ApplicationClient, PreviewPortEntry } from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { ErrorNotice } from "./error-notice.js";
import { pageDefinitions } from "./navigation.js";
import { PageTitle } from "./page-title.js";

export type PreviewState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; ports: readonly PreviewPortEntry[] };

export function previewStateFrom(cause: unknown): PreviewState {
  const message = cause instanceof Error ? cause.message : "";
  return /unavailable/i.test(message)
    ? { kind: "unavailable" }
    : { kind: "error", message: "Could not read container ports. Retry." };
}

export function ContainerPreviewView({
  state,
  onRefresh,
}: {
  state: PreviewState;
  onRefresh(): void;
}) {
  return (
    <main
      className="container-preview-page"
      aria-label={pageDefinitions["container-preview"].label}
    >
      <PageTitle page="container-preview" />
      <section className="settings-group container-preview-controls" aria-label="Preview ports">
        {state.kind === "loading" && <p role="status">Loading…</p>}
        {state.kind === "unavailable" && (
          <p role="status">
            Not available. Container preview works when Code60 runs in its Docker container on a
            loopback address.
          </p>
        )}
        {state.kind === "error" && <ErrorNotice message={state.message} />}
        {state.kind === "ready" && state.ports.length === 0 && (
          <p role="status">
            No web servers are listening in the container. Start one (for example a development
            server on port 3000) and it will appear here.
          </p>
        )}
        {state.kind === "ready" && state.ports.length > 0 && (
          <ul className="container-preview-ports" aria-label="Listening ports">
            {state.ports.map(({ port, url }) => (
              <li key={port}>
                <span className="container-preview-port">Port {port}</span>
                <a
                  className="container-preview-url"
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open preview of port ${port}`}
                >
                  {url}
                </a>
              </li>
            ))}
          </ul>
        )}
        {(state.kind === "ready" || state.kind === "error") && (
          <div>
            <AppButton type="button" variant="secondary" onClick={onRefresh}>
              Refresh
            </AppButton>
          </div>
        )}
      </section>
    </main>
  );
}

export function ContainerPreviewPage({
  api,
  visible,
}: {
  api: ApplicationClient;
  visible: boolean;
}) {
  const [state, setState] = useState<PreviewState>({ kind: "loading" });
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = generation.current;
    if (!api.previewPorts) {
      setState({ kind: "unavailable" });
      return;
    }
    try {
      const next = await api.previewPorts();
      if (generation.current !== current) return;
      setState(next.enabled ? { kind: "ready", ports: next.ports } : { kind: "unavailable" });
    } catch (cause) {
      if (generation.current === current) setState(previewStateFrom(cause));
    }
  }, [api]);
  useEffect(() => {
    if (!visible) return;
    const current = ++generation.current;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await load();
      if (generation.current === current) timer = setTimeout(() => void poll(), 3_000);
    };
    void poll();
    return () => {
      generation.current++;
      clearTimeout(timer);
    };
  }, [visible, load]);
  return <ContainerPreviewView state={state} onRefresh={() => void load()} />;
}
