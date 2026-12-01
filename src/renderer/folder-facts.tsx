import type { ReactNode } from "react";

export const GIT_READY = "Repository: changes stay in isolated worktrees";
export const GIT_NONE = "Not a repository: agents edit these files in place";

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
        <dd>None. Agents run with your OS user permissions.</dd>
      </div>
      {hasMcpConfig && (
        <div className="picker-summary-field">
          <dt>.mcp.json</dt>
          <dd>Found. Its servers stay off until you approve them in MCP Servers.</dd>
        </div>
      )}
    </dl>
  );
}
