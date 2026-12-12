import { loadedProjects, storedProjects } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { Button as AppButton } from "./carbon/button.js";
import { Modal } from "./modal.js";
import { pluginProjects, storedProjectId } from "./plugins/index.js";
import { LaunchConfirmation, NewRun, NewSession } from "./run-dialogs.js";
import type { useUpdateNotice } from "./updates.js";

type DialogProps = Pick<
  AppPagesProps,
  | "api"
  | "state"
  | "project"
  | "busy"
  | "error"
  | "setError"
  | "attempt"
  | "notify"
  | "updates"
  | "orchestratorConfigured"
> & {
  updateNotice: ReturnType<typeof useUpdateNotice>;
  openUpdates(): void;
};
export function AppDialogs({
  api,
  state,
  project,
  busy,
  error,
  setError,
  attempt,
  notify,
  updates,
  orchestratorConfigured,
  updateNotice,
  openUpdates,
}: DialogProps) {
  const snapshot = state?.snapshot;
  const database = snapshot?.database ?? null;
  const directory = snapshot?.directory;
  const {
    setup,
    setSetup,
    configurationEditor,
    setConfigurationEditor,
    confirmation,
    setConfirmation,
    setSelected,
  } = project;
  return (
    <>
      {updateNotice.notice && (
        <Modal
          footer={
            <>
              <AppButton variant="secondary" type="button" onClick={updateNotice.dismiss}>
                Later
              </AppButton>
              <AppButton
                variant="primary"
                type="button"
                onClick={() => {
                  updateNotice.dismiss();
                  openUpdates();
                  void updates.act("download");
                }}
              >
                Download now
              </AppButton>
            </>
          }
          size="sm"
          title="Update available"
          busy={false}
          onClose={updateNotice.dismiss}
        >
          <p>Code60 {updateNotice.notice} is available.</p>
          <p>Download now, or keep working and download later from the footer or Settings.</p>
        </Modal>
      )}
      {setup && snapshot && (
        <NewSession
          snapshot={snapshot}
          projects={pluginProjects(storedProjects(snapshot), loadedProjects(snapshot))}
          initialProject={storedProjectId(loadedProjects(snapshot), snapshot.projectId)}
          busy={busy}
          error={error}
          onClose={() => setSetup(false)}
          onStart={async (request) => {
            await attempt(async () => {
              // The session starts in the project the dialog chose, loaded or not.
              const ids = await api.start({
                ...request,
                databaseEpoch: snapshot.databaseEpoch ?? 0,
              });
              const first = ids[0];
              if (!first) return;
              setSelected(first);
              setSetup(false);
              setConfirmation({ launchId: first, count: ids.length });
            });
          }}
        />
      )}
      {configurationEditor && snapshot && (
        <NewRun
          snapshot={snapshot}
          busy={busy}
          error={error}
          configurationName={configurationEditor === "new" ? "" : configurationEditor.name}
          initial={configurationEditor === "new" ? undefined : configurationEditor.settings}
          onClose={() => setConfigurationEditor(undefined)}
          onStart={async (request, name) => {
            const { prompt: _prompt, configurationId: _id, ...settings } = request;
            if (
              await attempt(() =>
                api.saveConfiguration({
                  name: name ?? "",
                  settings,
                  ...(configurationEditor === "new" ? {} : { id: configurationEditor.id }),
                }),
              )
            ) {
              setConfigurationEditor(undefined);
              notify("Run configuration saved.");
            }
          }}
        />
      )}
      {confirmation && (
        <LaunchConfirmation
          count={confirmation.count}
          busy={busy}
          error={error}
          onClose={() => {
            setConfirmation(undefined);
            setError("");
          }}
          onSave={async (name) => {
            const saved = await attempt(() =>
              api.saveConfiguration({ name, launchId: confirmation.launchId }),
            );
            if (saved) notify("Run configuration saved.");
            return saved;
          }}
        />
      )}
    </>
  );
}
