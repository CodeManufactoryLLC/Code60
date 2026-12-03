import { useCallback, useEffect, useRef, useState } from "react";
import type { ApplicationClient, WebServerCode, WebServerStatus } from "../bridge/index.js";
import { copyText } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { pageDefinitions } from "./navigation.js";
import { PageTitle } from "./page-title.js";

export function WebServerPage({ api, visible }: { api: ApplicationClient; visible: boolean }) {
  const [status, setStatus] = useState<WebServerStatus | null>(null);
  const [code, setCode] = useState<WebServerCode | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The status poll keeps trying on its own, so its failure clears once a read succeeds.
  const [statusError, setStatusError] = useState("");
  const generation = useRef(0);
  const revision = useRef(0);
  const inFlight = useRef(false);
  const lastStatus = useRef<WebServerStatus | null>(null);
  const applyStatus = useCallback((next: WebServerStatus) => {
    if (lastStatus.current?.url !== next.url || !next.enabled || !next.canManage) setCode(null);
    lastStatus.current = next;
    setStatus(next);
  }, []);
  useEffect(() => {
    setCode(null);
    const current = ++generation.current;
    if (!visible || !api.webServerStatus) return;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (inFlight.current) {
        timer = setTimeout(() => void poll(), 1_000);
        return;
      }
      const observed = revision.current;
      try {
        const next = await api.webServerStatus?.();
        if (generation.current !== current || !next) return;
        if (revision.current !== observed) {
          if (generation.current === current) timer = setTimeout(() => void poll(), 1_000);
          return;
        }
        applyStatus(next);
        setStatusError("");
        setNow(Date.now());
      } catch {
        if (generation.current === current)
          setStatusError("Could not read Remote Access Beta status. Code60 keeps trying.");
      }
      if (generation.current === current) timer = setTimeout(() => void poll(), 1_000);
    };
    void poll();
    return () => {
      generation.current++;
      clearTimeout(timer);
    };
  }, [api, visible, applyStatus]);
  useEffect(() => {
    if (code && code.expiresAt <= now) setCode(null);
  }, [code, now]);
  const newCode = async () => {
    if (!api.createWebServerCode) throw new Error("LAN pairing is unavailable.");
    const current = generation.current;
    const next = await api.createWebServerCode();
    if (generation.current === current) {
      setCode(next);
      setNow(Date.now());
    }
  };
  const action = async (perform: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    try {
      await perform();
    } catch (cause) {
      setError(errorMessage(cause, "Could not change Remote Access Beta."));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const change = (enabled: boolean) =>
    action(async () => {
      if (!api.setWebServerEnabled) throw new Error("Remote Access Beta is unavailable.");
      setCode(null);
      const current = generation.current;
      const next = await api.setWebServerEnabled({ enabled });
      if (generation.current !== current) return;
      applyStatus(next);
      if (next.enabled && next.state === "listening") await newCode();
    });
  return (
    <main className="web-server-page" aria-label={pageDefinitions["web-server"].label}>
      <PageTitle page="web-server" />
      <section className="settings-group web-server-controls" aria-label="LAN access">
        <div className="settings-row">
          <CarbonSwitch
            labelText={<>Enable Remote Access Beta</>}
            checked={status?.enabled ?? false}
            disabled={busy || !status?.canManage}
            onChange={(checked) => void change(checked)}
          />
        </div>
        <p role="status">
          {!status
            ? "Loading…"
            : {
                disabled: "Off",
                starting: "Starting…",
                listening: "Listening",
                stopping: "Stopping…",
                unavailable: "Unavailable",
              }[status.state]}
        </p>
        {status?.url && (
          <a href={status.url} target="_blank" rel="noopener noreferrer">
            {status.url}
          </a>
        )}
        {(error || statusError || status?.error) && (
          <ErrorNotice message={error || statusError || status?.error} />
        )}
        {status?.canManage && status.state === "unavailable" && (
          <AppButton type="button" disabled={busy} onClick={() => void change(true)}>
            Retry
          </AppButton>
        )}
        {status?.state === "listening" && status.canManage && (
          <div className="web-server-pairing">
            {code && (
              <>
                <output aria-label="LAN pairing code">{code.code}</output>
                <span>
                  Expires in {Math.max(0, Math.ceil((code.expiresAt - now) / 1000))} seconds
                </span>
                <AppButton
                  type="button"
                  disabled={busy}
                  onClick={() => void action(() => copyText(code.code))}
                >
                  Copy code
                </AppButton>
              </>
            )}
            <AppButton type="button" disabled={busy} onClick={() => void action(newCode)}>
              {code ? "New code" : "Generate pairing code"}
            </AppButton>
          </div>
        )}
        {status && !status.canManage && (
          <p>Manage access from the controlling localhost browser.</p>
        )}
      </section>
    </main>
  );
}
