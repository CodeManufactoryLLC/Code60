import { loadedProjects, storedProjects } from "../bridge/index.js";
import type { AppPagesProps } from "./app-page-props.js";
import { Button as AppButton } from "./carbon/button.js";
import { Modal } from "./modal.js";
import { pluginProjects, storedProjectId } from "./plugins/index.js";
import type { ProjectRequest } from "./project-selector.js";
import { ProjectSelectorDialog } from "./project-selector-dialog.js";
import { NewSession } from "./run-dialogs.js";
import type { useUpdateNotice } from "./updates.js";

type DialogProps = Pick<
  AppPagesProps,
  "api" | "state" | "project" | "busy" | "error" | "attempt" | "notify" | "updates"
> & {
  updateNotice: ReturnType<typeof useUpdateNotice>;
  openUpdates(): void;
  connection: Parameters<typeof ProjectSelectorDialog>[0]["connection"];
  /** The Project Selector's request, while it is open. */
  projectRequest: ProjectRequest | undefined;
  onProjectRequestDone(): void;
};
export function AppDialogs({
  api,
  state,
  project,
  busy,
  error,
  attempt,
  notify,
  updates,
  updateNotice,
  openUpdates,
  connection,
  projectRequest,
  onProjectRequestDone,
}: DialogProps) {
  const snapshot = state?.snapshot;
  const { setup, setSetup, setSelected } = project;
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
              notify("Agents started.");
            });
          }}
        />
      )}
      {/* After New Session, which can open it, so it stands in front. */}
      {projectRequest && snapshot && (
        <ProjectSelectorDialog
          api={api}
          snapshot={snapshot}
          request={projectRequest}
          connection={connection}
          busy={busy}
          error={error}
          onClose={onProjectRequestDone}
        />
      )}
    </>
  );
}
