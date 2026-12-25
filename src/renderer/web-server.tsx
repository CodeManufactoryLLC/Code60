import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ApplicationClient,
  LanDevice,
  LanDeviceForget,
  LanDevices,
  WebServerCode,
  WebServerStatus,
} from "../bridge/index.js";
import { copyText } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Switch as CarbonSwitch } from "./carbon/switch.js";
import { formatDateTime } from "./date-format.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { pageDefinitions } from "./navigation.js";
import { PageTitle } from "./page-title.js";

/**
 * One line about a remembered device. Its tab sessions are not shown: a closed tab keeps its
 * session until it expires, so a count would overstate what is open.
 */
export function lanDeviceDetail(device: LanDevice): string {
  return `Last used ${formatDateTime(device.lastSeenAt)}. Paired ${formatDateTime(device.pairedAt)}.`;
}

/** The remembered LAN devices, listed on the localhost page only. */
export function PairedDevices({
  devices,
  busy,
  onForget,
}: {
  devices: LanDevices;
  busy: boolean;
  onForget(request: LanDeviceForget): void;
}) {
  return (
    <section className="settings-group web-server-devices" aria-label="Paired devices">
      <h2 className="web-server-devices-heading">Paired devices</h2>
      <p className="web-server-devices-note">
        A device that pairs with a code is remembered, so new tabs connect without a code, also
        after Code60 restarts. A changed address or port needs a new code. Devices unused for 30
        days are forgotten.
      </p>
      {devices.error && <ErrorNotice message={devices.error} />}
      {devices.devices.length === 0 ? (
        <p className="web-server-devices-note">No paired devices</p>
      ) : (
        <ul className="web-server-device-list" aria-label="Paired devices">
          {devices.devices.map((device) => (
            <li className="web-server-device" key={device.id}>
              <span className="web-server-device-name">
                <strong>{device.label}</strong>
                <small className="web-server-device-detail">
                  {device.origin}. {lanDeviceDetail(device)}
                </small>
              </span>
              <AppButton
                type="button"
                variant="secondary"
                disabled={busy}
                aria-label={`Forget ${device.label}`}
                onClick={() => onForget({ id: device.id })}
              >
                Forget
              </AppButton>
            </li>
          ))}
        </ul>
      )}
      {(devices.devices.length > 1 || devices.error) && (
        <div>
          <AppButton
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => onForget({ all: true })}
          >
            Forget all
          </AppButton>
        </div>
      )}
    </section>
  );
}

export function WebServerPage({ api, visible }: { api: ApplicationClient; visible: boolean }) {
  const [status, setStatus] = useState<WebServerStatus | null>(null);
  const [code, setCode] = useState<WebServerCode | null>(null);
  const [devices, setDevices] = useState<LanDevices | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The status poll keeps trying on its own, so its failure clears once a read succeeds.
  const [statusError, setStatusError] = useState("");
  const generation = useRef(0);
  const revision = useRef(0);
  const inFlight = useRef(false);
  const lastStatus = useRef<WebServerStatus | null>(null);
  const lastDevices = useRef<string | undefined>(undefined);
  const applyStatus = useCallback((next: WebServerStatus) => {
    // The poll runs every second: a status read the same as the last one changes nothing.
    if (lastStatus.current && JSON.stringify(lastStatus.current) === JSON.stringify(next)) return;
    if (lastStatus.current?.url !== next.url || !next.enabled || !next.canManage) setCode(null);
    lastStatus.current = next;
    setStatus(next);
  }, []);
  useEffect(() => {
    setCode(null);
    const current = ++generation.current;
    if (!visible || !api.webServerStatus) return;
    let timer: ReturnType<typeof setTimeout>;
    // While the window is hidden the poll parks, and showing the window starts it again. Without
    // a document (a server render or a test without a DOM) the window counts as shown.
    const page = typeof document === "undefined" ? undefined : document;
    const hidden = () => page?.hidden === true;
    let parked = false;
    const poll = async () => {
      if (hidden()) {
        parked = true;
        return;
      }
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
        // Paired devices are listed on the localhost page only.
        const listed = next.canManage ? await api.lanDevices?.() : undefined;
        const listedText = JSON.stringify(listed ?? null);
        if (
          generation.current === current &&
          revision.current === observed &&
          listedText !== lastDevices.current
        ) {
          lastDevices.current = listedText;
          setDevices(listed ?? null);
        }
        setStatusError("");
        setNow(Date.now());
      } catch {
        if (generation.current === current)
          setStatusError("Could not read Remote Access Beta status. Code60 keeps trying.");
      }
      if (generation.current === current) timer = setTimeout(() => void poll(), 1_000);
    };
    const resume = () => {
      if (!parked || hidden() || generation.current !== current) return;
      parked = false;
      void poll();
    };
    page?.addEventListener("visibilitychange", resume);
    void poll();
    return () => {
      generation.current++;
      clearTimeout(timer);
      page?.removeEventListener("visibilitychange", resume);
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
  const forget = (request: LanDeviceForget) =>
    action(async () => {
      if (!api.forgetLanDevices) throw new Error("Paired devices are unavailable.");
      const current = generation.current;
      const next = await api.forgetLanDevices(request);
      if (generation.current === current) setDevices(next);
    });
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
            labelText={<>Remote access</>}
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
        {status && !status.canManage && <p>Managed from localhost only.</p>}
      </section>
      {status?.canManage && devices && (
        <PairedDevices devices={devices} busy={busy} onForget={(request) => void forget(request)} />
      )}
    </main>
  );
}
