import { Power } from "@carbon/icons-react";
import { InlineNotification } from "@carbon/react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useState } from "react";
import {
  type BrowserSession,
  confirmationPresentation,
  type GatewayFrame,
  type Interaction,
  type InteractionAnswer,
} from "../bridge/index.js";
import { ScanAccessKey } from "./access-key-qr.js";
import { App } from "./app.js";
import { useAppPreferences } from "./app-preferences.js";
import {
  browserRequest,
  connectBrowser,
  connectionPolicy,
  createBrowserClient,
  normalizePairingInput,
  operationRequest,
  otherBuild,
  pairBrowser,
  pairByEmail,
  resumableSession,
  resumeLanDevice,
  resumeServerDevice,
  saveBrowserSession,
  validatePairingCode,
  verificationMessage,
} from "./browser-client.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { ConnectionStateContext } from "./connection-state.js";
import { AskDesktop } from "./desktop-approval.js";
import { rendererTelemetry } from "./dev-telemetry.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { FolderFacts, GIT_NONE, GIT_READY } from "./folder-facts.js";
import { Modal } from "./modal.js";
import {
  READ_ONLY_NOTICE_CLASS,
  ReadOnlyWindow,
  readOnlyNotice,
  takeControlLabel,
} from "./read-only-window.js";
import { ServerDevices } from "./server-devices.js";

const HostPicker = lazy(() => import("./host-picker.js"));

function BrowserInteraction({
  session,
  interaction,
  onDone,
}: {
  session: BrowserSession;
  interaction: Interaction;
  onDone(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [disableAutoApprove, setDisableAutoApprove] = useState(false);
  const [acknowledgeWarning, setAcknowledgeWarning] = useState(false);
  const answer = async (
    accepted: boolean,
    choice?: string,
    filename?: string,
    options?: { disableAutoApprove?: boolean; acknowledgeWarning?: boolean },
  ) => {
    setBusy(true);
    setError("");
    const value: InteractionAnswer = {
      id: interaction.id,
      accepted,
      ...(choice ? { choice } : {}),
      ...(filename ? { filename } : {}),
      ...(options?.disableAutoApprove ? { disableAutoApprove: true } : {}),
      ...(options?.acknowledgeWarning ? { acknowledgeWarning: true } : {}),
    };
    try {
      await browserRequest("/api/interaction", session, value);
      onDone();
    } catch (cause) {
      setError(errorMessage(cause, "The decision could not be completed."));
    } finally {
      setBusy(false);
    }
  };
  if (interaction.kind === "pick")
    return (
      <Suspense fallback={null}>
        <HostPicker
          session={session}
          interaction={interaction}
          busy={busy}
          error={error}
          answer={answer}
        />
      </Suspense>
    );
  const presentation = confirmationPresentation[interaction.presentation];
  const projectContext = interaction.projectContext;
  const needsAck = projectContext?.restricted?.level === "warn";
  return (
    <Modal
      size="sm"
      title={interaction.title}
      busy={busy}
      onClose={() => void answer(false)}
      initialFocus={
        presentation?.danger ||
        interaction.presentation === "open-project" ||
        interaction.presentation === "open-search-project"
          ? ".cds--btn--secondary"
          : ".cds--btn--primary"
      }
      footer={
        <>
          <AppButton variant="secondary" disabled={busy} onClick={() => void answer(false)}>
            Cancel
          </AppButton>
          <AppButton
            variant="primary"
            className={presentation?.danger ? "destructive" : ""}
            disabled={busy || !presentation || (needsAck && !acknowledgeWarning)}
            onClick={() =>
              void answer(true, undefined, undefined, {
                ...(disableAutoApprove ? { disableAutoApprove: true } : {}),
                ...(acknowledgeWarning ? { acknowledgeWarning: true } : {}),
              })
            }
          >
            {presentation?.action ?? "Action unavailable"}
          </AppButton>
        </>
      }
    >
      {projectContext ? (
        <div className="project-confirm-card">
          <FolderFacts
            git={
              projectContext.gitStatus === "ready"
                ? GIT_READY
                : projectContext.gitStatus === "not_repository" ||
                    projectContext.gitStatus === "no_commits"
                  ? GIT_NONE
                  : (projectContext.gitMessage ?? "Git status unavailable")
            }
            hasMcpConfig={Boolean(projectContext.hasMcpConfig)}
            leading={
              <div className="picker-summary-field">
                <dt>Folder</dt>
                <dd>
                  <bdi>{projectContext.path}</bdi>
                </dd>
              </div>
            }
          />
          {projectContext.autoApproveEnabled && (
            <div className="picker-summary-option">
              <CarbonCheckbox
                id={`confirm-auto-approve-${interaction.id}`}
                labelText="Turn off auto-approve before opening"
                checked={disableAutoApprove}
                disabled={busy}
                onChange={(event) => setDisableAutoApprove(event.target.checked)}
              />
            </div>
          )}
          {projectContext.restricted?.level === "warn" && (
            <div className="picker-warning" role="alert">
              <p>
                <strong>Restricted folder warning:</strong> {projectContext.restricted.reason}
              </p>
              <CarbonCheckbox
                id={`confirm-ack-${interaction.id}`}
                labelText="I understand the risks and want to open this folder"
                checked={acknowledgeWarning}
                disabled={busy}
                onChange={(event) => setAcknowledgeWarning(event.target.checked)}
              />
            </div>
          )}
        </div>
      ) : (
        interaction.detail && <p>{interaction.detail}</p>
      )}
      {error && <ErrorNotice message={error} />}
    </Modal>
  );
}

export function BrowserApp() {
  const preferences = useAppPreferences();
  const [pairingMode, setPairingMode] = useState<"lan" | "server" | "internet">();
  const internet = pairingMode === "internet";
  const lanPairing = pairingMode === "lan";
  const [serverName, setServerName] = useState<string>();
  const [remember, setRemember] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [session, setSession] = useState<BrowserSession | null>(null);
  const [ready, setReady] = useState(false);
  const [requirePairing, setRequirePairing] = useState(true);
  const [client, setClient] = useState<ReturnType<typeof createBrowserClient>>();
  // A window another window took control from keeps its page, read-only.
  const [, rendered] = useReducer((count: number) => count + 1, 0);
  const [readOnlyWindow] = useState(
    () => new ReadOnlyWindow<ReturnType<typeof createBrowserClient>>(rendered),
  );
  const [useKey, setUseKey] = useState(false);
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const [link, setLink] = useState<{ url: string; answer(accepted: boolean): void } | null>(null);
  const [interactions, setInteractions] = useState<Interaction[]>([]);
  const connectionState = useMemo(
    () => ({ connected, epoch: connectionEpoch }),
    [connected, connectionEpoch],
  );
  const establish = useCallback(
    (value: BrowserSession | null) => {
      setDevicesOpen(false);
      saveBrowserSession(value);
      setSession(value);
      setClient(undefined);
      setConnected(false);
      setConnectionEpoch((current) => current + 1);
      setInteractions([]);
      readOnlyWindow.established(Boolean(value));
    },
    [readOnlyWindow],
  );
  const bootstrap = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const policy = await connectionPolicy();
      setRequirePairing(policy.requirePairing);
      setPairingMode(policy.pairingMode);
      setServerName(policy.serverName);
      if (policy.devTelemetry) rendererTelemetry.enable();
      let next = resumableSession();
      if (next) {
        try {
          next = await browserRequest<BrowserSession>("/api/session", next);
        } catch (cause) {
          if (cause instanceof Error && cause.message === verificationMessage) throw cause;
          next = null;
        }
      }
      // A LAN device that paired before connects each new tab without a code.
      if (!next && policy.pairingMode === "internet" && policy.emailPairing)
        next = await pairByEmail();
      if (!next && policy.pairingMode === "lan") next = await resumeLanDevice();
      if (!next && policy.serverName) next = await resumeServerDevice();
      if (!next && !policy.requirePairing) next = await connectBrowser();
      establish(next);
      setReady(true);
    } catch (cause) {
      setError(errorMessage(cause, "Could not connect to Code60."));
    } finally {
      setBusy(false);
    }
  }, [establish]);
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);
  useEffect(() => {
    if (!session?.controlling || session.server?.maintenance) return;
    const mismatch = otherBuild(session.version);
    if (mismatch) {
      setError(mismatch);
      establish(null);
      return;
    }
    let pendingLink: ((value: boolean) => void) | undefined;
    const cancelLink = () => pendingLink?.(false);
    const receive = (frame: GatewayFrame) => {
      if (frame.event === "resync") {
        setConnected(true);
        setConnectionEpoch((current) => current + 1);
        setInteractions([]);
      }
      if (frame.event === "disconnected") {
        cancelLink();
        if (session.server || internet) {
          setInteractions([]);
          setDevicesOpen(false);
        }
        setConnected(false);
      }
      if (frame.event === "interaction") {
        const next = frame.value as Interaction;
        setInteractions((current) =>
          current.some((entry) => entry.id === next.id) ? current : [...current, next],
        );
      }
      if (frame.event === "interaction-ended") {
        setInteractions((current) => current.filter((entry) => entry.id !== frame.value));
      }
      if (frame.event === "control-lost") readOnlyWindow.controlLost(next);
      if (frame.event === "control-lost")
        establish({
          ...session,
          controlling: false,
          ...(session.server
            ? {
                server: {
                  ...session.server,
                  controller: typeof frame.value === "string" ? frame.value : null,
                },
              }
            : {}),
        });
      if (frame.event === "verify-email") {
        // Preserve the paired tab's saved session across a fresh edge login.
        setSession(null);
        setReady(false);
        setError(verificationMessage);
      }
      if (frame.event === "session-reset") {
        establish(null);
        void bootstrap();
      }
    };
    let disposed = false;
    const next = createBrowserClient(session, receive, (url) => {
      if (disposed || pendingLink) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const answer = (accepted: boolean) => {
          if (pendingLink !== answer) return;
          pendingLink = undefined;
          setLink(null);
          if (accepted) window.open(url, "_blank", "noopener,noreferrer");
          resolve(accepted);
        };
        pendingLink = answer;
        setLink({ url, answer });
      });
    });
    void next.ready.then(() => {
      if (!disposed) readOnlyWindow.show(next);
      if (!disposed) setClient(next);
    });
    return () => {
      disposed = true;
      cancelLink();
      next.stop();
      setClient(undefined);
    };
  }, [session, establish, bootstrap, readOnlyWindow, internet]);
  const { view, readOnly } = readOnlyWindow.view(client, connectionState, Boolean(session));
  const disconnected = Boolean(
    (session?.server || internet) && session?.controlling && view && !connected,
  );
  const locked = readOnly || disconnected;
  useEffect(() => readOnlyWindow.guard(document, locked), [readOnlyWindow, locked]);
  const signOut = async () => {
    try {
      setBusy(true);
      await browserRequest("/api/sign-out", session, {});
      establish(null);
      setRemember(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const codeValidation = validatePairingCode(code, lanPairing, codeTouched, internet);
  const codeIncomplete = Boolean(validatePairingCode(code, lanPairing, true, internet));
  const pair = async () => {
    setCodeTouched(true);
    if (validatePairingCode(code, lanPairing, true, internet)) return;
    setBusy(true);
    setError("");
    try {
      establish(await pairBrowser(code, undefined, serverName ? remember : undefined));
      setCode("");
      setCodeTouched(false);
    } catch (cause) {
      setError(errorMessage(cause, "Could not pair this browser."));
    } finally {
      setBusy(false);
    }
  };
  const takeControl = async () => {
    setBusy(true);
    setError("");
    try {
      establish(await browserRequest<BrowserSession>("/api/control", session, {}));
    } catch (cause) {
      if (session?.server) await bootstrap();
      setError(errorMessage(cause, "Control could not be transferred."));
    } finally {
      setBusy(false);
    }
  };
  if (!ready || error === verificationMessage)
    return (
      <main className="browser-pairing">
        <h1 className={error ? "wordmark" : undefined}>{error ? "Code60" : "Connecting…"}</h1>
        {/* One notice says what failed, how to fix it and offers the retry. */}
        {error && (
          <ErrorNotice
            message={
              error === verificationMessage && internet && resumableSession()
                ? "Email verification is required to reconnect to Desktop. Reload this tab to sign in, then check the chat before sending anything again."
                : error
            }
            action={
              busy
                ? undefined
                : error === verificationMessage
                  ? { label: "Reload", onClick: () => window.location.reload() }
                  : { label: "Retry", onClick: () => void bootstrap() }
            }
          />
        )}
      </main>
    );
  if (session?.server?.maintenance)
    return (
      <main className="browser-pairing">
        <h1>{session.server.name} is in maintenance</h1>
        <p role="status">{session.server.maintenance}</p>
        <p>Ask the operator to check credentials and resume the server before reconnecting.</p>
        <AppButton onClick={() => window.location.reload()}>Reconnect</AppButton>
      </main>
    );
  if ((session?.server || internet) && session?.controlling && !view)
    return (
      <main className="browser-pairing">
        <p role="status">Connecting to {session.server?.name ?? "Desktop"}…</p>
        <AppButton disabled={busy} onClick={() => void bootstrap()}>
          Reconnect
        </AppButton>
        {error && <ErrorNotice message={error} />}
      </main>
    );
  if (!session?.controlling && !view)
    return (
      <main className="browser-pairing">
        <h1>
          {session
            ? "Take control of Code60"
            : requirePairing
              ? "Pair this browser"
              : "Connect to Code60"}
        </h1>
        {!session && internet && requirePairing && !useKey ? (
          <AskDesktop onPair={establish} onUseKey={() => setUseKey(true)} />
        ) : !session && requirePairing ? (
          <form
            className={internet ? "internet-pairing" : undefined}
            onSubmit={(event) => {
              event.preventDefault();
              void pair();
            }}
          >
            <div>
              {internet && (
                <>
                  <p>
                    Choose <strong>Show key QR</strong> on Desktop, then scan it here. You can also
                    paste the one-time key.
                  </p>
                  <ScanAccessKey
                    disabled={busy}
                    onStart={() => {
                      setCode("");
                      setCodeTouched(false);
                      setError("");
                    }}
                    onKey={(key) => {
                      setCode(key);
                      setCodeTouched(false);
                      setError("");
                    }}
                  />
                </>
              )}
              {pairingMode === "server" && (
                <p>
                  Pairing gives this browser control of {serverName || window.location.host},
                  including its terminal and tools. Enter the 16-character code from{" "}
                  <code>code60-gateway pair</code>.
                </p>
              )}
              {serverName && (
                <CarbonCheckbox
                  labelText="Remember this browser on this device"
                  checked={remember}
                  onChange={(event) => setRemember(event.target.checked)}
                />
              )}
              <div className="key-entry">
                <CarbonTextInput
                  labelText={internet ? "Access key" : "Pairing code"}
                  type={internet ? "password" : "text"}
                  autoFocus={!internet}
                  autoComplete="off"
                  inputMode={lanPairing ? "numeric" : "text"}
                  placeholder={lanPairing ? "123-456" : ""}
                  value={code}
                  invalid={Boolean(codeValidation)}
                  invalidText={codeValidation ?? undefined}
                  onBlur={() => setCodeTouched(true)}
                  onChange={(event) => {
                    const next = normalizePairingInput(event.target.value, lanPairing);
                    setCode(next);
                    if (!next) setCodeTouched(false);
                    if (error) setError("");
                  }}
                />
              </div>
            </div>
            <div className="key-submit">
              <AppButton
                variant="primary"
                type="submit"
                disabled={busy || !code.trim() || codeIncomplete}
              >
                Connect to Code60
              </AppButton>
            </div>
            {internet && (
              <AppButton
                className="small"
                disabled={busy}
                onClick={() => {
                  setUseKey(false);
                  setCode("");
                  setError("");
                  setCodeTouched(false);
                }}
              >
                Request access instead
              </AppButton>
            )}
            {internet && (
              <p>
                Only connect on a device you trust. This browser can access your computer’s files
                and terminal.
              </p>
            )}
          </form>
        ) : session ? (
          <>
            {session.server && (
              <p>
                Connected to {session.server.name}.{" "}
                {session.server.controller
                  ? `Device ${session.server.controller.slice(0, 8)} has control.`
                  : "No device has control."}
              </p>
            )}
            {session.server && (
              <AppButton disabled={busy} onClick={() => void signOut()}>
                Sign out
              </AppButton>
            )}
            <AppButton
              variant="primary"
              type="button"
              disabled={busy}
              onClick={() => void takeControl()}
            >
              Take control
            </AppButton>
            <AppButton
              type="button"
              onClick={() => {
                establish(null);
                void bootstrap();
              }}
            >
              Reconnect
            </AppButton>
          </>
        ) : (
          <AppButton type="button" disabled={busy} onClick={() => void bootstrap()}>
            Connect to Code60
          </AppButton>
        )}
        {error && <ErrorNotice message={error} />}
      </main>
    );
  return (
    <>
      {devicesOpen && session?.server && connected && (
        <ServerDevices session={session} close={() => setDevicesOpen(false)} signOut={signOut} />
      )}
      {disconnected && (
        <div className={READ_ONLY_NOTICE_CLASS}>
          <InlineNotification
            kind="warning"
            role="status"
            lowContrast
            hideCloseButton
            title={`Disconnected from ${session?.server?.name ?? "Desktop"}`}
            subtitle="Reconnecting. Changes are disabled until the current state loads."
          />
          <AppButton onClick={() => void bootstrap()}>Reconnect</AppButton>
        </div>
      )}
      {readOnly && (
        <div className={READ_ONLY_NOTICE_CLASS}>
          <InlineNotification
            kind="info"
            role={readOnlyWindow.attention ? "alert" : "status"}
            lowContrast
            hideCloseButton
            title={readOnlyNotice.title}
            subtitle={
              readOnlyWindow.attention
                ? readOnlyNotice.attention
                : session?.server
                  ? session.server.name +
                    " · Control transferred to device " +
                    (session.server.controller?.slice(0, 8) ?? "unknown")
                  : readOnlyNotice.subtitle
            }
          >
            {error && <ErrorNotice message={error} />}
          </InlineNotification>
          <AppButton
            variant="primary"
            type="button"
            disabled={busy || Boolean(session?.controlling)}
            onClick={takeControl}
          >
            {takeControlLabel(busy, Boolean(session?.controlling))}
          </AppButton>
          {session?.server && (
            <AppButton disabled={busy} onClick={() => void signOut()}>
              Sign out
            </AppButton>
          )}
        </div>
      )}
      {view && (
        <ConnectionStateContext.Provider
          value={readOnly ? { ...view.connection, readOnly } : view.connection}
        >
          <App
            key={readOnlyWindow.key(view.client)}
            api={view.client.api}
            preferences={preferences}
            connected={view.connection.connected}
            backendControls={
              <div className="backend-controls">
                {!view.connection.connected && <span role="status">Reconnecting…</span>}
                {!view.connection.connected && (
                  <AppButton
                    className="small ghost"
                    type="button"
                    onClick={() => {
                      establish(null);
                      void bootstrap();
                    }}
                  >
                    Reconnect
                  </AppButton>
                )}
                {session?.server ? (
                  <AppButton
                    className="small ghost"
                    disabled={!connected}
                    onClick={() => setDevicesOpen(true)}
                  >
                    Server access · {session.server.name}
                  </AppButton>
                ) : (
                  <AppButton
                    className="small ghost destructive"
                    type="button"
                    onClick={() =>
                      void operationRequest(session, "backend-stop").catch((cause) =>
                        setError(errorMessage(cause)),
                      )
                    }
                  >
                    <Power aria-hidden="true" />
                    Stop Code60 Backend
                  </AppButton>
                )}
                {error && <ErrorNotice message={error} />}
              </div>
            }
          />
        </ConnectionStateContext.Provider>
      )}
      {link && (
        <Modal
          size="sm"
          title="Open web link?"
          busy={false}
          onClose={() => link.answer(false)}
          footer={
            <>
              <AppButton variant="secondary" onClick={() => link.answer(false)}>
                Cancel
              </AppButton>
              <AppButton variant="primary" onClick={() => link.answer(true)}>
                Open link
              </AppButton>
            </>
          }
        >
          <p>{link.url}</p>
        </Modal>
      )}
      {interactions[0] && session && (
        <BrowserInteraction
          key={interactions[0].id}
          session={session}
          interaction={interactions[0]}
          onDone={() =>
            setInteractions((current) =>
              current.filter((entry) => entry.id !== interactions[0]?.id),
            )
          }
        />
      )}
    </>
  );
}
