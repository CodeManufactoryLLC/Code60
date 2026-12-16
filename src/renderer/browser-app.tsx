import { InlineNotification } from "@carbon/react";
import {
  type KeyboardEvent,
  lazy,
  Suspense,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type BrowserSession,
  confirmationPresentation,
  type GatewayFrame,
  type Interaction,
  type InteractionAnswer,
} from "../bridge/index.js";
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
  resumableSession,
  saveBrowserSession,
  validatePairingCode,
} from "./browser-client.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { ConnectionStateContext } from "./connection-state.js";
import { rendererTelemetry } from "./dev-telemetry.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { FolderFacts, GIT_NONE, GIT_READY } from "./folder-facts.js";
import { Modal } from "./modal.js";
import { READ_ONLY_INTERACTIVE, readOnlyKeyBlocked, readOnlyNotice } from "./read-only-window.js";

const HostPicker = lazy(() => import("./host-picker.js"));

type BrowserClient = ReturnType<typeof createBrowserClient>;
/** What a window keeps on screen, read-only, after another window took control. */
type FrozenView = { client: BrowserClient; connection: { connected: boolean; epoch: number } };
/** Each client's page is its own App instance; a frozen page keeps the instance it had. */
const clientKeys = new WeakMap<BrowserClient, number>();
let nextClientKey = 0;
const clientKey = (client: BrowserClient) => {
  let key = clientKeys.get(client);
  if (key === undefined) {
    key = ++nextClientKey;
    clientKeys.set(client, key);
  }
  return key;
};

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
        <p>{interaction.detail}</p>
      )}
      {error && <ErrorNotice message={error} />}
    </Modal>
  );
}

export function BrowserApp() {
  const preferences = useAppPreferences();
  const lanPairing = window.location.hostname !== "127.0.0.1";
  const [session, setSession] = useState<BrowserSession | null>(null);
  const [ready, setReady] = useState(false);
  const [requirePairing, setRequirePairing] = useState(true);
  const [client, setClient] = useState<BrowserClient>();
  const [frozen, setFrozen] = useState<FrozenView | null>(null);
  const [readOnlyAttention, setReadOnlyAttention] = useState(false);
  const readOnlyNoticeRef = useRef<HTMLDivElement>(null);
  const shownClient = useRef<BrowserClient | undefined>(undefined);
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
  const shownConnection = useRef(connectionState);
  shownConnection.current = connectionState;
  const establish = useCallback((value: BrowserSession | null) => {
    saveBrowserSession(value);
    setSession(value);
    setClient(undefined);
    setConnected(false);
    setConnectionEpoch((current) => current + 1);
    setInteractions([]);
    setReadOnlyAttention(false);
    if (!value) {
      shownClient.current = undefined;
      setFrozen(null);
    }
  }, []);
  const bootstrap = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const policy = await connectionPolicy();
      setRequirePairing(policy.requirePairing);
      if (policy.devTelemetry) rendererTelemetry.enable();
      let next = resumableSession();
      if (next) {
        try {
          next = await browserRequest<BrowserSession>("/api/session", next);
        } catch {
          next = null;
        }
      }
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
    if (!session?.controlling) return;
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
      if (frame.event === "control-lost") {
        // Keep the page this window shows, read-only, rather than replacing it.
        if (shownClient.current === next) {
          next.freeze();
          setFrozen({ client: next, connection: shownConnection.current });
        }
        establish({ ...session, controlling: false });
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
      if (disposed) return;
      shownClient.current = next;
      setClient(next);
      setFrozen(null);
    });
    return () => {
      disposed = true;
      cancelLink();
      next.stop();
      setClient(undefined);
    };
  }, [session, establish, bootstrap]);
  const codeValidation = validatePairingCode(code, lanPairing, codeTouched);
  const codeIncomplete = Boolean(validatePairingCode(code, lanPairing, true));
  const pair = async () => {
    setCodeTouched(true);
    if (validatePairingCode(code, lanPairing, true)) return;
    setBusy(true);
    setError("");
    try {
      establish(await pairBrowser(code));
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
      setError(errorMessage(cause, "Control could not be transferred."));
    } finally {
      setBusy(false);
    }
  };
  if (!ready)
    return (
      <main className="browser-pairing">
        <h1>{error ? "Code60" : "Connecting…"}</h1>
        {/* One notice says what failed, how to fix it and offers the retry. */}
        {error && (
          <ErrorNotice
            message={error}
            action={
              busy ? undefined : { label: "Retry connection", onClick: () => void bootstrap() }
            }
          />
        )}
      </main>
    );
  /** A frozen window stops input that could change something and points at Take control. */
  const refuse = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setReadOnlyAttention(true);
    readOnlyNoticeRef.current?.querySelector("button")?.focus();
  };
  const readOnlyInput = {
    onClickCapture: (event: SyntheticEvent) => {
      if ((event.target as Element).closest?.(READ_ONLY_INTERACTIVE)) refuse(event);
    },
    onMouseDownCapture: (event: SyntheticEvent) => {
      if ((event.target as Element).closest?.(READ_ONLY_INTERACTIVE)) refuse(event);
    },
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (readOnlyKeyBlocked(event.key, event)) refuse(event);
    },
    onSubmitCapture: refuse,
    onPasteCapture: refuse,
    onDropCapture: refuse,
  };
  const view = client
    ? { client, connection: connectionState }
    : frozen && session
      ? frozen
      : undefined;
  const readOnly = Boolean(view && !client);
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
        {!session && requirePairing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void pair();
            }}
          >
            <div>
              <CarbonTextInput
                labelText={<>Pairing code</>}
                autoFocus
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
            <AppButton
              variant="primary"
              type="submit"
              disabled={busy || !code.trim() || codeIncomplete}
            >
              Connect to Code60
            </AppButton>
          </form>
        ) : session ? (
          <>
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
      {readOnly && (
        <div ref={readOnlyNoticeRef} className="read-only-window-notice">
          <InlineNotification
            kind="info"
            role={readOnlyAttention ? "alert" : "status"}
            lowContrast
            hideCloseButton
            title={readOnlyNotice.title}
            subtitle={readOnlyAttention ? readOnlyNotice.attention : readOnlyNotice.subtitle}
          >
            {error && <ErrorNotice message={error} />}
          </InlineNotification>
          <AppButton
            variant="primary"
            type="button"
            disabled={busy || Boolean(session?.controlling)}
            onClick={() => void takeControl()}
          >
            {busy || session?.controlling ? readOnlyNotice.busy : readOnlyNotice.action}
          </AppButton>
        </div>
      )}
      {view && (
        <div className="read-only-window-boundary" {...(readOnly ? readOnlyInput : {})}>
          <ConnectionStateContext.Provider value={view.connection}>
            <App
              key={clientKey(view.client)}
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
                  <AppButton
                    className="small ghost"
                    type="button"
                    onClick={() =>
                      void operationRequest(session, "backend-stop").catch((cause) =>
                        setError(errorMessage(cause)),
                      )
                    }
                  >
                    Stop Code60 Backend
                  </AppButton>
                  {error && <ErrorNotice message={error} />}
                </div>
              }
            />
          </ConnectionStateContext.Provider>
        </div>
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
