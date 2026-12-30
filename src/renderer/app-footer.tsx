import type { ReactNode } from "react";
import type { AppPagesProps } from "./app-page-props.js";
import { newestMessage, newestProjectMessage } from "./chat-presentation.js";
import { PollingWidget } from "./polling.js";
import { SidebarFooterActions } from "./sidebar-footer-actions.js";
import { UpdateIndicator, type useUpdates } from "./updates.js";

type FooterProps = Pick<
  AppPagesProps,
  "api" | "state" | "transcripts" | "tabs" | "workerId" | "busy" | "connectDatabase"
> & {
  backendControls: ReactNode;
  updates: ReturnType<typeof useUpdates>;
  openUpdates(): void;
  onReturn(): void;
  closeWorkspace(): void;
};
export function AppFooter({
  api,
  state,
  transcripts,
  tabs,
  workerId,
  busy,
  connectDatabase,
  updates,
  backendControls,
  openUpdates,
  onReturn,
  closeWorkspace,
}: FooterProps) {
  const snapshot = state?.snapshot;
  const database = snapshot?.database ?? null;
  return (
    <footer className="app-footer">
      <div className="footer-sidebar">
        {snapshot && (
          <PollingWidget
            disabled={!database}
            key={database ?? "none"}
            polling={snapshot.polling}
            api={api}
            messageScope={
              tabs.active === "chat" ? "selected conversation" : "current project sessions"
            }
            messageAt={
              tabs.active === "chat"
                ? workerId && (transcripts.errors[workerId] || !transcripts.events[workerId])
                  ? null
                  : newestMessage(
                      workerId ? (transcripts.events[workerId] ?? []) : (state?.chatEvents ?? []),
                    )
                : transcripts.pending || Object.keys(transcripts.errors).length
                  ? null
                  : newestProjectMessage(snapshot.runs, transcripts.events)
            }
          />
        )}
        <SidebarFooterActions
          returnDisabled={busy || !snapshot}
          databaseDisabled={busy || !snapshot || Boolean(snapshot.active)}
          onDatabase={(mode) => {
            closeWorkspace();
            connectDatabase(mode);
          }}
          onReturn={onReturn}
        />
      </div>
      <UpdateIndicator
        state={updates.state}
        onOpen={() => {
          closeWorkspace();
          openUpdates();
        }}
      />
      <div className="workspace-runtime">
        {backendControls}
        <div className="app-version" role="note" aria-label="Running Code60 version">
          Code60 {snapshot?.versions.code60 ?? "Version unavailable"}
        </div>
      </div>
    </footer>
  );
}
