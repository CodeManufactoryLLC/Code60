import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  type BrowserSession,
  confirmationPresentation,
  connectionStatusSchema,
  GATEWAY_VERSION,
  type GatewayFrame,
  type Interaction,
  type InteractionAnswer,
} from "../bridge/index.js";
import { App } from "./app.js";
import { useAppPreferences } from "./app-preferences.js";
import {
  browserRequest,
  connectBrowser,
  createBrowserClient,
  normalizePairingInput,
  pairBrowser,
  saveBrowserSession,
  savedBrowserSession,
  validatePairingCode,
} from "./browser-client.js";
import { randomId } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { ConnectionStateContext } from "./connection-state.js";
import { Modal } from "./modal.js";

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
      setError(cause instanceof Error ? cause.message : "The decision could not be completed.");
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
          <dl className="picker-summary-grid">
            <div className="picker-summary-field">
              <dt>Folder</dt>
              <dd>
                <bdi>{projectContext.path}</bdi>
              </dd>
            </div>
            <div className="picker-summary-field">
              <dt>Git isolation</dt>
              <dd>
                {projectContext.gitStatus === "ready"
                  ? "Worktree ready"
                  : projectContext.gitStatus === "not_repository" ||
                      projectContext.gitStatus === "no_commits"
                    ? "No Git: direct in-place edits until Git is initialized"
                    : (projectContext.gitMessage ?? "Git status unavailable")}
              </dd>
            </div>
            <div className="picker-summary-field">
              <dt>Execution boundary</dt>
              <dd>Agents run unsandboxed with your OS user permissions.</dd>
            </div>
            {projectContext.hasMcpConfig && (
              <div className="picker-summary-field">
                <dt>Project MCP config</dt>
                <dd>.mcp.json detected. Servers stay inactive until approved in MCP Servers.</dd>
              </div>
            )}
            <div className="picker-summary-field">
              <dt>Auto-approve</dt>
              <dd>
                {projectContext.autoApproveEnabled
                  ? "Currently on for orchestration chats and workers."
                  : "Currently off."}
              </dd>
            </div>
          </dl>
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
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}

export function BrowserApp() {
  const preferences = useAppPreferences();
  const lanPairing = window.location.hostname !== "127.0.0.1";
  const [session, setSession] = useState<BrowserSession | null>(null);
  const [ready, setReady] = useState(false);
  const [requirePairing, setRequirePairing] = useState(true);
  const [client, setClient] = useState<ReturnType<typeof createBrowserClient>>();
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
  const establish = useCallback((value: BrowserSession | null) => {
    saveBrowserSession(value);
    setSession(value);
    setClient(undefined);
    setConnected(false);
    setConnectionEpoch((current) => current + 1);
    setInteractions([]);
  }, []);
  const bootstrap = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const policy = connectionStatusSchema.parse(await browserRequest("/api/connection", null));
      setRequirePairing(policy.requirePairing);
      let next = savedBrowserSession();
      if (next?.version !== GATEWAY_VERSION) next = null;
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
      setError(cause instanceof Error ? cause.message : "Could not connect to Code60.");
    } finally {
      setBusy(false);
    }
  }, [establish]);
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);
  useEffect(() => {
    if (!session?.controlling) return;
    if (session.version !== GATEWAY_VERSION) {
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
      if (frame.event === "control-lost") establish({ ...session, controlling: false });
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
      if (!disposed) setClient(next);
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
      setError(cause instanceof Error ? cause.message : "Pairing failed.");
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
      setError(cause instanceof Error ? cause.message : "Control could not be transferred.");
    } finally {
      setBusy(false);
    }
  };
  if (!ready)
    return (
      <main className="browser-pairing">
        <h1>{error ? "Backend unavailable" : "Connecting to Code60"}</h1>
        {error && <p role="alert">{error}</p>}
        {error && (
          <p>
            Start or inspect the local backend with <code>code60 open</code> or{" "}
            <code>code60 service status</code>, then retry.
          </p>
        )}
        {error && (
          <AppButton type="button" disabled={busy} onClick={() => void bootstrap()}>
            Retry connection
          </AppButton>
        )}
      </main>
    );
  if (!session?.controlling)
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
            <p>
              {lanPairing ? (
                "Enter the 6-digit pairing code from Web Server (Beta) on the computer running Code60 (codes expire after 60 seconds)."
              ) : (
                <>
                  Run <code>code60 open</code> on this computer and enter its pairing code (codes
                  expire after 60 seconds).
                </>
              )}
            </p>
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
            <p>
              Code60 is controlled by another browser window. Taking control keeps approved work
              running and dismisses its pending dialogs.
            </p>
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
        {error && <p role="alert">{error}</p>}
      </main>
    );
  return (
    <>
      {client && (
        <ConnectionStateContext.Provider value={connectionState}>
          <App
            api={client.api}
            preferences={preferences}
            connected={connected}
            backendControls={
              <div className="backend-controls">
                <span role="status">
                  {connected ? "Backend connected" : "Reconnecting to backend…"}
                </span>
                {!connected && (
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
                    void browserRequest("/api/operation", session, {
                      id: randomId(),
                      operation: "backend-stop",
                    }).catch((cause) => setError(String(cause)))
                  }
                >
                  Stop Code60 Backend
                </AppButton>
                {error && <span role="alert">{error}</span>}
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
      {interactions[0] && (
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
