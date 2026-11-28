import type { ReactNode } from "react";
import type { PageAction, PrimaryPageAction } from "./content-page-header.js";
import { isSettingsSection, type PageId, type SettingsSectionId } from "./navigation.js";
import { ControlDescription } from "./overlays.js";
import { PageTitle } from "./page-title.js";

/** A Settings page header: its title, an optional accessible explanation, and page-wide actions. */
export function SettingsHeader({
  id,
  page,
  tip,
  children,
  actions,
  primaryAction,
  actionBarItems,
}: {
  id?: string;
  page: PageId | SettingsSectionId;
  tip?: string;
  children?: ReactNode;
  actions?: readonly PageAction[] | undefined;
  primaryAction?: PrimaryPageAction | undefined;
  actionBarItems?: ReactNode | undefined;
}) {
  return (
    <div className="settings-section-header">
      <div className="settings-title">
        <PageTitle
          page={page}
          as={isSettingsSection(page) ? "h1" : "h2"}
          id={id}
          actions={actions}
          primaryAction={primaryAction}
          actionBarItems={actionBarItems}
        />
        {tip && <ControlDescription>{tip}</ControlDescription>}
      </div>
      {children && <div className="settings-actions">{children}</div>}
    </div>
  );
}

/** A bordered card of settings rows, grouped under its optional title. */
export function SettingsCard({ title, children }: { title?: string; children: ReactNode }) {
  if (!title) return <div className="settings-card">{children}</div>;
  return (
    <fieldset className="settings-card">
      <legend className="settings-card-title">{title}</legend>
      {children}
    </fieldset>
  );
}
