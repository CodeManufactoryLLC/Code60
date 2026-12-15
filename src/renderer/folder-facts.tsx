import type { ReactNode } from "react";

export const GIT_READY = "Yes";
export const GIT_NONE = "No: edits files in place";

/** Facts about a folder that is about to become a project, shared by the picker and confirmations. */
export function FolderFacts({
  git,
  hasMcpConfig,
  leading,
}: {
  git: string;
  hasMcpConfig: boolean;
  leading?: ReactNode;
}) {
  return (
    <dl className="picker-summary-grid">
      {leading}
      <div className="picker-summary-field">
        <dt>Git</dt>
        <dd>{git}</dd>
      </div>
      <div className="picker-summary-field">
        <dt>Sandbox</dt>
        <dd>None</dd>
      </div>
      {hasMcpConfig && (
        <div className="picker-summary-field">
          <dt>MCP config</dt>
          <dd>Found</dd>
        </div>
      )}
    </dl>
  );
}
