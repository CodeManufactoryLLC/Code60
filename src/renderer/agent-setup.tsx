import { ClickableTile, ProgressBar } from "@carbon/react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type ApplicationClient,
  type ProviderLoginChallenge,
  type ProviderLoginMethod,
  type ProviderSetupIdentity,
  providerLoginChallengeSchema,
  type SetupBegin,
  type SetupProviderId,
  type Snapshot,
} from "../bridge/index.js";
import { AgentLogo } from "./agent-logo.js";
import { copyText } from "./browser-platform.js";
import { Button as AppButton } from "./carbon/button.js";
import { Select, TextInput } from "./carbon/fields.js";
import { errorMessage } from "./error-message.js";
import { ErrorNotice } from "./error-notice.js";
import { Icon } from "./icons.js";
import { Modal } from "./modal.js";
import { SharingNotice } from "./sharing-notice.js";

/** How long the dialog waits for the install scan before it opens without it. */
export const SETUP_OPEN_WAIT_MS = 3_000;

export function AgentSetupWizard({
  windowControls,
  snapshot,
  api,
  mode,
  provider,
  onClose,
}: {
  windowControls?: ReactNode;
  snapshot: Snapshot;
  api: ApplicationClient;
  mode: SetupBegin["mode"];
  /** The connected provider to sign in to again; used with mode "reauth". */
  provider?: string | undefined;
  onClose(): void;
}) {
  const codeForm = useId();
  const sharingNotice = useId();
  const started = useRef(false);
  const closing = useRef(false);
  const attemptInFlight = useRef(false);
  const [pending, setPending] = useState<{ provider: string; revision: number } | null>(null);
  const [connected, setConnected] = useState<string | null>(null);
  const saveInFlight = useRef(false);
  const autoSaveSession = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = useRef(false);
  const [waited, setWaited] = useState(false);
  const [error, setError] = useState("");
  const [loginStarting, setLoginStarting] = useState(false);
  const [loginAttempt, setLoginAttempt] = useState<ProviderSetupIdentity | null>(null);
  const [challenge, setChallenge] = useState<ProviderLoginChallenge | null>(null);
  const [pollWarning, setPollWarning] = useState("");
  const [method, setMethod] = useState<ProviderLoginMethod>("default");
  const [authorizationCode, setAuthorizationCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const setup = snapshot.agentSetup;
  const session = setup?.session;
  const providers = setup?.providers ?? [];
  const starting =
    pending !== null &&
    (snapshot.revision <= pending.revision || session?.candidate !== pending.provider);
  // Signing in again never offers other providers: it stays on the one being signed in to.
  const reauth = (session?.mode ?? mode) === "reauth";
  const candidate = providers.find(
    (p) =>
      p.id ===
      (starting
        ? pending?.provider
        : (session?.candidate ?? connected ?? (mode === "reauth" ? provider : null))),
  );
  useEffect(() => {
    setMethod(candidate?.loginMethods?.[0] ?? "default");
  }, [candidate?.loginMethods?.[0]]);
  const challengeId = challenge?.challengeId ?? null;
  const previousChallenge = useRef<string | null>(null);
  useEffect(() => {
    if (challengeId !== previousChallenge.current) {
      previousChallenge.current = challengeId;
      setAuthorizationCode("");
      setSubmitting(false);
    }
  }, [challengeId]);
  const setupAction = session?.setupAction ?? session?.codexAction;
  const canStartLogin = !!(
    candidate &&
    setupAction &&
    (api.installProviderForSetup || (candidate.id === "codex" && api.installCodexForSetup))
  );
  const setupPrompt =
    !starting &&
    session?.phase === "failed" &&
    canStartLogin &&
    (session.failureReason === "missing" || session.failureReason === "authentication");
  const success = connected !== null;
  const identified = success || (!starting && session?.detected === true);
  const busy =
    starting ||
    saving ||
    loginStarting ||
    session?.phase === "installing" ||
    session?.phase === "authenticating" ||
    session?.phase === "detecting" ||
    session?.phase === "connecting" ||
    (session?.phase === "success" && !success && !error);
  const choosing = !reauth && !busy && !success && (!session || session.phase === "select");
  const connectingLabel = reauth ? "Signing in to:" : "Connecting to:";
  const heading = choosing
    ? setup?.complete || mode === "add"
      ? "Connect another provider"
      : "Choose your primary provider"
    : `${connectingLabel} ${candidate?.name ?? "provider"}`;
  const finish = useCallback(async () => {
    if (!session?.id || !session.candidate || saveInFlight.current) return;
    saveInFlight.current = true;
    setSaving(true);
    setError("");
    try {
      await api.finishAgentSetup({ sessionId: session.id });
      setConnected(session.candidate);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }, [api, session?.id, session?.candidate]);
  useEffect(() => {
    if (pending && snapshot.revision > pending.revision && session?.candidate === pending.provider)
      setPending(null);
  }, [pending, snapshot.revision, session?.candidate]);
  useEffect(() => {
    // A reopened dialog can briefly see the previous session's retiring snapshot.
    // Only our own begin request consumes this dialog's one-time startup guard.
    if (session || started.current || closing.current || connected || saving) return;
    started.current = true;
    const request: SetupBegin | null =
      mode === "reauth" ? (provider ? { mode, provider } : null) : { mode };
    if (!request) {
      setError("Choose a connected provider to sign in to.");
      return;
    }
    void api.beginAgentSetup(request).catch((cause: unknown) => setError(errorMessage(cause)));
  }, [api, mode, provider, session, connected, saving]);
  useEffect(() => {
    if (session?.phase !== "success" || autoSaveSession.current === session.id) return;
    autoSaveSession.current = session.id;
    void finish();
  }, [session?.phase, session?.id, finish]);
  useEffect(() => {
    setChallenge(null);
    setPollWarning("");
    const read =
      api.readProviderSetup ??
      (api.readCodexSetup
        ? async (identity: ProviderSetupIdentity) => {
            const result = await api.readCodexSetup?.({
              sessionId: identity.sessionId,
              attemptId: identity.attemptId,
            });
            return {
              ...result,
              challenge: result?.challenge
                ? { ...result.challenge, kind: "device" as const, challengeId: identity.attemptId }
                : null,
            };
          }
        : undefined);
    if (
      !loginAttempt ||
      !read ||
      session?.id !== loginAttempt.sessionId ||
      !["installing", "authenticating", "connecting"].includes(session.phase)
    )
      return;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const progress = await read(loginAttempt);
        if (stopped) return;
        failures = 0;
        setPollWarning("");
        const parsed = providerLoginChallengeSchema.safeParse(progress.challenge);
        setChallenge(progress.phase === "authenticating" && parsed.success ? parsed.data : null);
      } catch {
        if (!stopped) {
          failures += 1;
          if (failures >= 3) {
            setChallenge(null);
            setPollWarning("");
            setError("Lost connection to sign-in status. Retry or cancel setup.");
          } else {
            setPollWarning("Connection hiccup — retrying sign-in status…");
          }
        }
      }
      if (!stopped) timer = setTimeout(() => void poll(), 1_000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [api, loginAttempt, session?.id, session?.phase]);
  async function invoke(action: () => Promise<void>) {
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }
  async function close() {
    if (saveInFlight.current || closing.current) return;
    closing.current = true;
    try {
      await invoke(async () => {
        if (session && !connected) await api.abandonAgentSetup({ sessionId: session.id });
        onClose();
      });
    } finally {
      closing.current = false;
    }
  }
  async function attempt(provider: string) {
    if (!session || !provider || busy || attemptInFlight.current) return;
    attemptInFlight.current = true;
    setPending({ provider, revision: snapshot.revision });
    setError("");
    setChallenge(null);
    setLoginAttempt(null);
    try {
      await api.attemptAgentSetup({ sessionId: session.id, provider });
    } catch (cause) {
      setPending(null);
      setError(errorMessage(cause));
    } finally {
      attemptInFlight.current = false;
    }
  }
  async function startLogin(install: boolean) {
    const generic = install ? api.installProviderForSetup : api.loginProviderForSetup;
    const legacy = install ? api.installCodexForSetup : api.loginCodexForSetup;
    if (
      !session ||
      !candidate ||
      (!generic && !(candidate.id === "codex" && legacy)) ||
      attemptInFlight.current ||
      busy
    )
      return;
    attemptInFlight.current = true;
    setLoginStarting(true);
    setError("");
    setChallenge(null);
    try {
      const request = { sessionId: session.id, provider: candidate.id as SetupProviderId, method };
      const result = generic ? await generic(request) : await legacy?.({ sessionId: session.id });
      if (result)
        setLoginAttempt({
          sessionId: session.id,
          provider: request.provider,
          attemptId: result.attemptId,
        });
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : `Could not start ${candidate.name} setup. Retry.`,
      );
    } finally {
      attemptInFlight.current = false;
      setLoginStarting(false);
    }
  }
  async function submitLogin(accepted?: boolean) {
    if (!loginAttempt || !challenge || !api.submitProviderSetup || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await api.submitProviderSetup({
        ...loginAttempt,
        challengeId: challenge.challengeId,
        answer:
          challenge.kind === "confirmation"
            ? { kind: "confirmation", accepted: accepted === true }
            : challenge.kind === "api-key"
              ? { kind: "api-key", key: authorizationCode.trim() }
              : { kind: "code", code: authorizationCode.trim() },
      });
      setAuthorizationCode("");
      setChallenge(null);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Could not submit this sign-in step. Retry or cancel setup.",
      );
    } finally {
      setSubmitting(false);
    }
  }
  async function addAnother() {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setSaving(true);
    await invoke(async () => {
      await api.beginAgentSetup({ mode: "add" });
      setConnected(null);
    });
    saveInFlight.current = false;
    setSaving(false);
  }
  // The choice list leaves out connected providers and groups the rest by the install scan, so the
  // dialog first opens once the session and scan are in: a list that regrouped would move every
  // tile and the focus. A stalled scan opens it anyway after a bound.
  const holding =
    !shown.current &&
    !waited &&
    !reauth &&
    !connected &&
    !error &&
    (!session || session.scanning === true);
  useEffect(() => {
    if (!holding) return;
    const timer = setTimeout(() => setWaited(true), SETUP_OPEN_WAIT_MS);
    return () => clearTimeout(timer);
  }, [holding]);
  if (holding) return null;
  shown.current = true;
  return (
    <Modal
      footer={
        <>
          {session?.phase === "authenticating" && challenge?.kind === "confirmation" ? (
            <>
              <AppButton
                variant="secondary"
                type="button"
                disabled={submitting}
                onClick={() => void submitLogin(false)}
              >
                {challenge.confirmation === "keep-openrouter-key-in-memory"
                  ? "Cancel"
                  : "Don’t save"}
              </AppButton>
              <AppButton
                variant="primary"
                type="button"
                disabled={submitting}
                onClick={() => void submitLogin(true)}
              >
                {challenge.confirmation === "keep-openrouter-key-in-memory"
                  ? "Keep until restart"
                  : "Save login"}
              </AppButton>
            </>
          ) : busy && !saving ? (
            <>
              <AppButton
                variant="secondary"
                type="button"
                onClick={() =>
                  session &&
                  void invoke(async () => {
                    if (loginAttempt && api.cancelProviderSetup)
                      await api.cancelProviderSetup(loginAttempt);
                    else if (loginAttempt && api.cancelCodexSetup)
                      await api.cancelCodexSetup({
                        sessionId: loginAttempt.sessionId,
                        attemptId: loginAttempt.attemptId,
                      });
                    else await api.cancelAgentSetup({ sessionId: session.id });
                    setLoginAttempt(null);
                    setChallenge(null);
                    setPending(null);
                  })
                }
              >
                Cancel attempt
              </AppButton>
              {session?.phase === "authenticating" &&
                (challenge?.kind === "code" || challenge?.kind === "api-key") && (
                  <AppButton
                    variant="primary"
                    form={codeForm}
                    type="submit"
                    disabled={submitting || !authorizationCode.trim()}
                  >
                    {challenge?.kind === "api-key" ? "Save key" : "Complete sign-in"}
                  </AppButton>
                )}
            </>
          ) : success ? (
            <>
              {!reauth && !providers.every((p) => setup?.enabled.includes(p.id)) && (
                <AppButton
                  variant="secondary"
                  type="button"
                  disabled={saving}
                  onClick={() => void addAnother()}
                >
                  Add another provider
                </AppButton>
              )}
              <AppButton
                type="button"
                className="primary"
                disabled={saving}
                onClick={() => void close()}
              >
                {mode === "primary" ? "Start using Code60" : "Done"}
              </AppButton>
            </>
          ) : session?.phase === "failed" || (session?.phase === "success" && error) ? (
            <>
              <AppButton variant="secondary" type="button" onClick={() => void close()}>
                Close
              </AppButton>
              {canStartLogin ? (
                <AppButton
                  type="button"
                  className="primary"
                  onClick={() => void startLogin(setupAction === "install")}
                >
                  {setupAction === "install"
                    ? `Install ${candidate.name} and sign in`
                    : candidate.loginMethods?.includes("api-key")
                      ? "Enter OpenRouter API key"
                      : `Sign in to ${candidate.name}`}
                </AppButton>
              ) : (
                <AppButton
                  type="button"
                  variant="primary"
                  onClick={() => {
                    if (session.phase === "success") void finish();
                    else if (candidate) void attempt(candidate.id);
                  }}
                >
                  Retry
                </AppButton>
              )}
            </>
          ) : (
            <AppButton
              variant="secondary"
              type="button"
              disabled={saving}
              onClick={() => void close()}
            >
              Cancel
            </AppButton>
          )}
        </>
      }
      title={heading}
      titleContent={
        !choosing && candidate ? (
          <span className="agent-setup-title">
            <span>{connectingLabel}</span>
            <span className="agent-setup-title-provider">
              <AgentLogo id={candidate.logo} size={22} />
              <span>{candidate.name}</span>
            </span>
          </span>
        ) : undefined
      }
      className="agent-setup-dialog"
      busy={saving}
      onClose={() => void close()}
      closeLabel="Close provider setup"
      initialFocus={
        success
          ? ".cds--modal-footer .cds--btn--primary"
          : session?.phase === "authenticating" && challenge?.kind === "confirmation"
            ? ".cds--modal-footer .cds--btn--primary"
            : choosing && session
              ? ".agent-choice"
              : challenge?.kind === "code" || challenge?.kind === "api-key"
                ? ".provider-code-login input"
                : setupPrompt
                  ? ".cds--modal-footer .cds--btn--primary"
                  : undefined
      }
    >
      {windowControls}
      <div className="agent-setup-body">
        {choosing &&
          (() => {
            const available = providers.filter((p) => !session?.verified.includes(p.id));
            const hasScan = available.some((p) => p.installed !== undefined);
            const installedList = available.filter((p) => p.installed === true);
            const installableList = available.filter((p) => p.installed !== true);
            const recommendedIds = new Set(["code60", "claude", "codex", "antigravity", "copilot"]);
            const groups =
              hasScan && installedList.length > 0 && installableList.length > 0
                ? [
                    { title: "Installed on this machine", items: installedList },
                    { title: "Install & connect", items: installableList },
                  ]
                : available.length > 5
                  ? [
                      {
                        title: "Recommended",
                        items: available.filter((p) => recommendedIds.has(p.id)),
                      },
                      {
                        title: "More providers",
                        items: available.filter((p) => !recommendedIds.has(p.id)),
                      },
                    ].filter((group) => group.items.length > 0)
                  : [{ title: null, items: available }];
            const renderTile = (p: (typeof available)[number]) => (
              <ClickableTile
                key={p.id}
                role="button"
                disabled={!session || saving}
                className="agent-choice"
                onClick={() => void attempt(p.id)}
                onKeyDown={(event) => {
                  const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"];
                  if (!keys.includes(event.key)) return;
                  event.preventDefault();
                  const container =
                    event.currentTarget.closest(".agent-choices") ??
                    event.currentTarget.parentElement;
                  const cards = Array.from(
                    container?.querySelectorAll<HTMLElement>(".agent-choice[tabindex='0']") ?? [],
                  );
                  const index = cards.indexOf(event.currentTarget);
                  const next =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? cards.length - 1
                        : (index +
                            (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) +
                            cards.length) %
                          cards.length;
                  cards[next]?.focus();
                }}
              >
                <AgentLogo id={p.logo} />
                <span>{p.name}</span>
              </ClickableTile>
            );
            return (
              <fieldset
                className="agent-choices"
                disabled={!session || saving}
                aria-describedby={sharingNotice}
              >
                <legend className="sr-only">{heading}</legend>
                {groups.map((group) =>
                  group.title ? (
                    <section
                      key={group.title}
                      className="agent-choice-group"
                      aria-label={group.title}
                    >
                      <h3 className="agent-choice-group-title">{group.title}</h3>
                      <div className="agent-choice-grid">{group.items.map(renderTile)}</div>
                    </section>
                  ) : (
                    group.items.map(renderTile)
                  ),
                )}
              </fieldset>
            );
          })()}
        {choosing && (
          <SharingNotice id={sharingNotice}>
            Your prompts, code and files go to the provider you choose. Disconnect any time.
          </SharingNotice>
        )}
        {!choosing && candidate && (
          <div className="agent-connection">
            {/* While it connects the row is held as hidden space, so a later "Detected" does not
                push the bar and status down. */}
            {(identified || busy) && (
              <div
                className="agent-identity"
                data-pending={!identified || undefined}
                aria-hidden={!identified || undefined}
              >
                <span className="agent-status">
                  <Icon name="checkmark" />
                  {success ? "Connected" : "Detected"}
                </span>
              </div>
            )}
            {challenge && session?.phase === "authenticating" && (
              <section className="codex-device-login" aria-label={`${candidate.name} sign-in`}>
                {challenge.kind !== "confirmation" && (
                  <>
                    {challenge.kind === "device" && (
                      <output aria-label="Device code">{challenge.userCode}</output>
                    )}
                    <div>
                      {challenge.kind === "device" && (
                        <AppButton
                          type="button"
                          onClick={() =>
                            void copyText(challenge.userCode).catch(() =>
                              setError(
                                "Could not copy the device code. Select and copy it instead.",
                              ),
                            )
                          }
                        >
                          Copy code
                        </AppButton>
                      )}
                      <a href={challenge.verificationUrl} target="_blank" rel="noopener noreferrer">
                        {challenge.kind === "api-key"
                          ? "Get an OpenRouter key"
                          : "Open sign-in page"}
                      </a>
                    </div>
                  </>
                )}
                {challenge.kind === "api-key" ? (
                  <form
                    id={codeForm}
                    className="provider-code-login"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitLogin();
                    }}
                  >
                    <TextInput
                      labelText="OpenRouter API key"
                      aria-label="OpenRouter API key"
                      type="password"
                      value={authorizationCode}
                      onChange={(event) => setAuthorizationCode(event.target.value)}
                      autoComplete="new-password"
                      spellCheck={false}
                      maxLength={512}
                    />
                  </form>
                ) : challenge.kind === "code" ? (
                  <form
                    id={codeForm}
                    className="provider-code-login"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitLogin();
                    }}
                  >
                    <TextInput
                      labelText="Authorization code"
                      aria-label="Authorization code"
                      value={authorizationCode}
                      onChange={(event) => setAuthorizationCode(event.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={4096}
                    />
                  </form>
                ) : challenge.kind === "confirmation" ? (
                  <>
                    <p>
                      {challenge.confirmation === "keep-openrouter-key-in-memory"
                        ? "Keychain unavailable. Keep the key in memory until restart?"
                        : "Keychain unavailable. Save your Copilot login in a private file?"}
                    </p>
                  </>
                ) : (
                  <p>Waiting for sign-in…</p>
                )}
              </section>
            )}
            {/* Once connected the bar stays as hidden space, so the status under it holds still. */}
            {(busy || success) && (
              <div className="agent-connection-progress" data-idle={!busy || undefined}>
                <ProgressBar
                  hideLabel
                  label={
                    session?.phase === "detecting" ? "Detecting provider" : "Connecting provider"
                  }
                />
              </div>
            )}
            <p
              className="agent-connection-status"
              data-busy={busy || undefined}
              role="status"
              aria-live="polite"
            >
              {starting || session?.phase === "detecting"
                ? `Detecting ${candidate.name}…`
                : saving || (session?.phase === "success" && !error)
                  ? success
                    ? `${candidate.name} connected`
                    : "Saving connection…"
                  : session?.phase === "installing"
                    ? `Installing ${candidate.name}…`
                    : session?.phase === "authenticating"
                      ? `Waiting for ${candidate.name} sign-in…`
                      : session?.phase === "connecting"
                        ? `Connecting to ${candidate.name}…`
                        : success
                          ? `${candidate.name} connected`
                          : ""}
            </p>
            {pollWarning && <p role="status">{pollWarning}</p>}
            {!starting && session?.phase === "failed" && (
              <>
                {setupPrompt ? (
                  <p className="agent-setup-prompt">{session.error}</p>
                ) : (
                  session.error && <ErrorNotice message={session.error} />
                )}
                {canStartLogin && (candidate.loginMethods?.length ?? 0) > 1 && (
                  <Select
                    className="field-choice"
                    labelText="Sign-in method"
                    aria-label="Sign-in method"
                    value={method}
                    onChange={(event) => setMethod(event.target.value as ProviderLoginMethod)}
                  >
                    {candidate.loginMethods?.map((item) => (
                      <option key={item} value={item}>
                        {
                          {
                            "api-key": "OpenRouter API key",
                            "claude-subscription": "Claude subscription",
                            "claude-console": "Anthropic Console",
                            chatgpt: "ChatGPT",
                            "github-copilot": "GitHub Copilot",
                            default: "Browser sign-in",
                          }[item]
                        }
                      </option>
                    ))}
                  </Select>
                )}
                <section aria-label="Connection help">
                  {!reauth && (
                    <AppButton
                      type="button"
                      onClick={() =>
                        void invoke(async () => {
                          if (session) await api.cancelAgentSetup({ sessionId: session.id });
                        })
                      }
                    >
                      Choose another provider
                    </AppButton>
                  )}
                  {canStartLogin && (
                    <AppButton disabled={saving} onClick={() => void attempt(candidate.id)}>
                      Retry
                    </AppButton>
                  )}
                </section>
              </>
            )}
          </div>
        )}
        {error && <ErrorNotice message={error} />}
      </div>
    </Modal>
  );
}
