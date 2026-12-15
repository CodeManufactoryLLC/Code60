import type { PageId, SettingsSectionId } from "./navigation.js";
import { NavigationHomePage } from "./navigation-home-page.js";
import { hubChildren } from "./navigation-tree.js";

/** The System page: every page that shows and maintains Code60 itself, as one plain list. */
export function SystemPage({
  database,
  onOpen,
}: {
  database: string | null;
  onOpen(id: PageId | SettingsSectionId): void;
}) {
  return (
    <NavigationHomePage
      page="system"
      cards={hubChildren("system", database)}
      onOpen={({ target }) => {
        if (target.kind === "page" || target.kind === "settings") onOpen(target.id);
      }}
    />
  );
}
