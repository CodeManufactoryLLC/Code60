import { useEffect, useState } from "react";
import type { BrowserSession, LanDeviceForget, ServerDeviceList } from "../bridge/index.js";
import { browserRequest, isConnectionLoss } from "./browser-client.js";
import { Button } from "./carbon/button.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Modal } from "./modal.js";

/** A proxy can lose the reply after revocation. Read back one device, never retry the write. */
export async function revokeServerDevice(session: BrowserSession, target: LanDeviceForget) {
  try {
    return await browserRequest<ServerDeviceList>("/api/server-revoke", session, target);
  } catch (cause) {
    if (!(cause instanceof Error) || !isConnectionLoss(cause.message)) throw cause;
    if ("id" in target) {
      const current = await browserRequest<ServerDeviceList>("/api/server-devices", session).catch(
        () => null,
      );
      if (current && !current.error && !current.devices.some((entry) => entry.id === target.id))
        return current;
    }
    throw new Error("Could not confirm revocation. Check the device list before retrying.");
  }
}

/** Only the controlling tab can read the list or revoke other devices. */
export function ServerDevices({
  session,
  close,
  signOut,
}: {
  session: BrowserSession;
  close(): void;
  signOut(): Promise<void>;
}) {
  const [list, setList] = useState<ServerDeviceList>();
  const [target, setTarget] = useState<LanDeviceForget>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let disposed = false;
    void browserRequest<ServerDeviceList>("/api/server-devices", session)
      .then((result) => {
        if (!disposed) setList(result);
      })
      .catch((cause) => {
        if (!disposed) setError(errorMessage(cause));
      });
    return () => {
      disposed = true;
    };
  }, [session]);
  const revoke = async () => {
    if (!target || busy) return;
    setBusy(true);
    setError("");
    try {
      setList(await revokeServerDevice(session, target));
      setTarget(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ServerDevicesView
      {...{ session, close, signOut, list, target, setTarget, busy, error, revoke }}
    />
  );
}

export function ServerDevicesView({
  session,
  close,
  signOut,
  list,
  target,
  setTarget,
  busy,
  error,
  revoke,
}: {
  session: BrowserSession;
  close(): void;
  signOut(): Promise<void>;
  list: ServerDeviceList | undefined;
  target: LanDeviceForget | undefined;
  setTarget(value: LanDeviceForget | undefined): void;
  busy: boolean;
  error: string;
  revoke(): Promise<void>;
}) {
  const label = target && ("id" in target ? `device ${target.id.slice(0, 8)}` : "all devices");
  return (
    <Modal
      title={target ? `Revoke ${label}?` : "Server access"}
      busy={busy}
      onClose={close}
      footer={
        target ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setTarget(undefined)}>
              Cancel
            </Button>
            <Button className="destructive" disabled={busy} onClick={() => void revoke()}>
              Confirm revocation
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" disabled={busy} onClick={close}>
              Close
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void signOut()}>
              Sign out
            </Button>
          </>
        )
      }
    >
      {target ? (
        <p>
          Access ends immediately and unused pairing codes expire. Approved work continues. A new
          code is required to pair again.
        </p>
      ) : (
        <>
          <p>
            Connected to <strong>{session.server?.name}</strong> at {window.location.host}. Files,
            tools and terminals run there. Desktop previews and loopback sign-in callbacks are
            unavailable.
          </p>
          {list?.devices.map((device) => (
            <section key={device.id} className="server-device">
              <strong>
                {device.label} · {device.id.slice(0, 8)}
                {device.id === session.server?.deviceId ? " (this device)" : ""}
              </strong>
              <p>
                {device.id === list.controller ? "In control · " : ""}
                {device.remembered ? "Remembered" : "Session only"} · Last connected{" "}
                {new Date(device.lastSeenAt).toLocaleString()}
              </p>
              {device.id !== session.server?.deviceId && (
                <Button
                  className="small ghost destructive"
                  onClick={() => setTarget({ id: device.id })}
                >
                  Revoke device
                </Button>
              )}
            </section>
          ))}
          {list && (
            <Button className="small ghost destructive" onClick={() => setTarget({ all: true })}>
              Revoke all devices
            </Button>
          )}
          {list?.error && <ErrorNotice message={list.error} />}
        </>
      )}
      {error && <ErrorNotice message={error} />}
    </Modal>
  );
}
