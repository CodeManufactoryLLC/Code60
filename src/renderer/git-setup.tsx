import { useEffect, useRef, useState } from "react";
import {
  type ApplicationClient,
  type FilePreview,
  type GitReadiness,
  type GitSetupSession,
  isSensitiveGitSetupPath,
  type ProjectRequestIdentity,
} from "../bridge/index.js";
import { Button as AppButton } from "./carbon/button.js";
import { Checkbox as CarbonCheckbox } from "./carbon/choices.js";
import { TextInput as CarbonTextInput } from "./carbon/fields.js";
import { ChatNotice } from "./chat-notice.js";
import { Modal } from "./modal.js";

export function GitReadinessNotice({
  state,
  onSetup,
  onCheck,
}: {
  state: GitReadiness;
  onSetup(): void;
  onCheck(): void;
}) {
  if (state.status === "ready") return null;
  const canSetup = ["not_repository", "no_commits"].includes(state.status);
  return (
    <ChatNotice
      tone="warning"
      label="Project Git setup"
      className="git-readiness"
      text={
        <>
          <p className="git-readiness-title">Set up Git to enable workers and change review</p>
          <p className="git-readiness-detail">
            {state.status === "missing" ? (
              <>
                Git is not installed. Install it (macOS: <code>xcode-select --install</code>, Linux:{" "}
                <code>sudo apt install git</code>), then check again.
              </>
            ) : (
              state.message
            )}
          </p>
        </>
      }
    >
      {canSetup ? (
        <AppButton type="button" variant="primary" className="small" onClick={onSetup}>
          Set up Git
        </AppButton>
      ) : null}
      <AppButton
        type="button"
        variant={canSetup ? "quiet" : "primary"}
        className="small"
        onClick={onCheck}
      >
        Check again
      </AppButton>
    </ChatNotice>
  );
}

export function GitSetupDialog({
  api,
  project,
  projectId,
  databaseEpoch,
  onClose,
  onReady,
}: ProjectRequestIdentity & {
  api: ApplicationClient;
  project: string;
  onClose(): void;
  onReady?(): void;
}) {
  const [session, setSession] = useState<GitSetupSession>();
  const [selected, setSelected] = useState<string[]>([]);
  const [fileFilter, setFileFilter] = useState("");
  const [fileId, setFileId] = useState<string>();
  const [preview, setPreview] = useState<FilePreview | null>();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void api.cancelGitSetup({ project, projectId, databaseEpoch }).catch(() => {});
    };
  }, [api, project, projectId, databaseEpoch]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The explicit retry counter requests a fresh main-process preview.
  useEffect(() => {
    let current = true;
    setBusy(true);
    setError("");
    setSession(undefined);
    setFileId(undefined);
    void api
      .beginGitSetup({ project, projectId, databaseEpoch })
      .then(
        (session) => {
          if (!current) return;
          setSession(session);
          setSelected(
            session.files
              .filter((file) => !isSensitiveGitSetupPath(file.path))
              .map((file) => file.id),
          );
          setName(session.author.name || "Code60");
          setEmail(session.author.email || "code60@local");
        },
        (cause: unknown) => {
          if (current) setError(cause instanceof Error ? cause.message : String(cause));
        },
      )
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [api, project, projectId, databaseEpoch, attempt]);
  useEffect(() => {
    let current = true;
    setPreview(undefined);
    if (session && fileId)
      void api
        .previewGitSetupFile({
          project,
          projectId,
          databaseEpoch,
          sessionId: session.sessionId,
          fileId,
        })
        .then(
          (preview) => {
            if (current) setPreview(preview);
          },
          (cause: unknown) => {
            if (current)
              setPreview({
                path: "",
                text: null,
                size: null,
                modifiedAt: null,
                error: cause instanceof Error ? cause.message : String(cause),
              });
          },
        );
    return () => {
      current = false;
    };
  }, [api, project, projectId, databaseEpoch, session, fileId]);
  async function commit() {
    if (!session || busy) return;
    setBusy(true);
    setError("");
    const selectedPaths = new Set(
      session.files.filter((file) => selected.includes(file.id)).map((file) => file.path),
    );
    try {
      const result = await api.commitGitSetup({
        project,
        projectId,
        databaseEpoch,
        sessionId: session.sessionId,
        fileIds: selected,
        name,
        email,
      });
      if (!mounted.current) return;
      if (result.readiness.status === "ready" && !result.error) {
        if (onReady) {
          onReady();
          return;
        }
        setReady(true);
        setSession(undefined);
        return;
      }
      setReady(result.readiness.status === "ready");
      setError(
        result.error ?? (result.readiness.status === "ready" ? "" : result.readiness.message),
      );
      if (result.readiness.status === "ready") {
        setSession(undefined);
      } else if (result.nextSession) {
        const next = result.nextSession;
        const preservedIds = next.files
          .filter((file) => selectedPaths.has(file.path))
          .map((file) => file.id);
        setSession(next);
        setSelected(
          preservedIds.length > 0 || selectedPaths.size === 0
            ? preservedIds
            : next.files
                .filter((file) => !isSensitiveGitSetupPath(file.path))
                .map((file) => file.id),
        );
      }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function cancel() {
    await api.cancelGitSetup({ project, projectId, databaseEpoch }).catch((cause) => {
      if (mounted.current) setError(String(cause));
    });
    if (mounted.current) setBusy(false);
  }
  return (
    <Modal
      footer={
        <>
          {ready ? (
            <AppButton variant="primary" type="button" onClick={onClose}>
              Return to Chat
            </AppButton>
          ) : (
            <>
              {busy ? (
                <AppButton variant="secondary" type="button" onClick={() => void cancel()}>
                  Cancel Git setup
                </AppButton>
              ) : (
                <AppButton variant="secondary" type="button" onClick={onClose}>
                  Close
                </AppButton>
              )}
              {session && (
                <AppButton
                  type="button"
                  className="primary"
                  disabled={
                    busy ||
                    !name.trim() ||
                    !email.trim() ||
                    (!selected.length && (session.files.length > 0 || session.excluded.length > 0))
                  }
                  onClick={() => void commit()}
                >
                  {session.files.length === 0 && session.excluded.length === 0
                    ? "Create empty initial commit"
                    : "Create initial commit"}
                </AppButton>
              )}
            </>
          )}
        </>
      }
      title="Set up Git"
      busy={busy}
      wide
      onClose={onClose}
    >
      <div className="git-setup-body">
        <p>Select files for the initial commit.</p>
        {error && (
          <p className="error-banner" role="alert">
            {error}
          </p>
        )}
        {busy && (
          <p role="status">{session ? "Creating initial commit…" : "Checking project files…"}</p>
        )}
        {ready ? (
          <p>Git is ready. Return to Chat to continue.</p>
        ) : (
          <>
            {!busy && (
              <AppButton type="button" onClick={() => setAttempt((value) => value + 1)}>
                Refresh setup preview
              </AppButton>
            )}
            {session && (
              <>
                {session.files.length > 0 ? (
                  (() => {
                    const needle = fileFilter.trim().toLowerCase();
                    const visibleFiles =
                      session.files.length > 5 && needle
                        ? session.files.filter((file) => file.path.toLowerCase().includes(needle))
                        : session.files;
                    return (
                      <>
                        <div className="review-actions">
                          <AppButton
                            type="button"
                            disabled={busy}
                            onClick={() => setSelected(session.files.map((file) => file.id))}
                          >
                            Select all files
                          </AppButton>
                          <AppButton type="button" disabled={busy} onClick={() => setSelected([])}>
                            Clear selection
                          </AppButton>
                          <span>
                            {selected.length} {selected.length === 1 ? "file" : "files"} selected
                          </span>
                        </div>
                        {session.files.length > 5 && (
                          <div className="git-setup-filter">
                            <CarbonTextInput
                              labelText="Filter files"
                              placeholder="Filter files by path"
                              value={fileFilter}
                              disabled={busy}
                              onChange={(event) => setFileFilter(event.target.value)}
                            />
                          </div>
                        )}
                        <div className="git-setup-files">
                          <fieldset disabled={busy}>
                            <legend>Files for the initial commit</legend>
                            {visibleFiles.length > 0 ? (
                              visibleFiles.map((file) => {
                                const sensitive = isSensitiveGitSetupPath(file.path);
                                return (
                                  <div className="git-setup-file" key={file.id}>
                                    <div className="git-setup-file-choice">
                                      <CarbonCheckbox
                                        labelText={<>{file.path}</>}
                                        checked={selected.includes(file.id)}
                                        onChange={(event) =>
                                          setSelected((ids) =>
                                            event.target.checked
                                              ? [...ids, file.id]
                                              : ids.filter((id) => id !== file.id),
                                          )
                                        }
                                      />
                                      {sensitive && (
                                        <span className="git-setup-sensitive">
                                          Possible secret file: unchecked by default
                                        </span>
                                      )}
                                    </div>
                                    <AppButton
                                      type="button"
                                      onClick={() => setFileId(file.id)}
                                      aria-label={`Preview ${file.path}`}
                                    >
                                      Preview
                                    </AppButton>
                                  </div>
                                );
                              })
                            ) : (
                              <p className="muted">No matching files.</p>
                            )}
                          </fieldset>
                          {fileId && (
                            <section aria-label="Git setup file preview">
                              <h3>{session.files.find((file) => file.id === fileId)?.path}</h3>
                              {!preview ? (
                                <p>Loading preview…</p>
                              ) : preview.error ? (
                                <p>{preview.error}</p>
                              ) : (
                                <pre>{preview.text}</pre>
                              )}
                            </section>
                          )}
                        </div>
                        {selected.length === 0 && (
                          <p className="git-setup-hint">
                            Select at least one file to create the initial commit.
                          </p>
                        )}
                      </>
                    );
                  })()
                ) : (
                  <p>No files found yet. Code60 will create an empty initial commit.</p>
                )}
                {session.excluded.length > 0 && (
                  <details>
                    <summary>Files not included</summary>
                    <ul>
                      {session.excluded.map((entry) => (
                        <li key={entry}>{entry}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="git-setup-author">
                  <div>
                    <CarbonTextInput
                      labelText={<>Git author name</>}
                      value={name}
                      disabled={busy}
                      invalid={!name.trim()}
                      invalidText="Git author name is required."
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>
                  <div>
                    <CarbonTextInput
                      labelText={<>Git author email</>}
                      value={email}
                      disabled={busy}
                      invalid={!email.trim()}
                      invalidText="Git author email is required."
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
