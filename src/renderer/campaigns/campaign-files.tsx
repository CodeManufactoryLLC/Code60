import { Document, Folder } from "@carbon/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CampaignFileEntry } from "../../bridge/index.js";
import { CarbonTree, type TreeItem } from "../carbon/tree.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { useTreeOpenMenu } from "../tree-open-menu.js";
import type { TreeOpener } from "../tree-open-model.js";
import { fileName, workspaceEntries } from "./campaign-model.js";

/**
 * A workspace's files and folders by path.
 * @param folders listed folders by path; one not listed yet shows Loading
 */
export function fileItems(
  folders: ReadonlyMap<string, readonly CampaignFileEntry[]>,
  path = "",
): TreeItem[] | undefined {
  const entries = folders.get(path);
  return (
    entries &&
    workspaceEntries(path, entries).map((entry) => ({
      id: entry.path,
      label: fileName(entry.path),
      branch: entry.directory,
      icon: entry.directory ? Folder : Document,
      ...(entry.directory ? { children: fileItems(folders, entry.path) } : {}),
    }))
  );
}

/** The files a campaign's agents and the person share, read while the tab is shown. */
export function WorkspaceFiles({
  active,
  version,
  selected,
  list,
  onFile,
  opener,
}: {
  active: boolean;
  /** Read listed folders again when this goes up. */
  version: number;
  selected: string | undefined;
  list(path: string): Promise<CampaignFileEntry[]>;
  onFile(path: string): void;
  /** Open and Open with for the rows; without it the rows have no menu. */
  opener?: TreeOpener | undefined;
}) {
  const open = useTreeOpenMenu(opener);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [folders, setFolders] = useState<ReadonlyMap<string, readonly CampaignFileEntry[]>>(
    () => new Map(),
  );
  const [failure, setFailure] = useState("");
  const latest = useRef(list);
  latest.current = list;
  const read = useCallback(async (paths: readonly string[]) => {
    const failures = await Promise.all(
      paths.map(async (path) => {
        try {
          const entries = await latest.current(path);
          setFolders((now) => new Map(now).set(path, entries));
          return "";
        } catch (cause) {
          setFolders((now) => new Map(now).set(path, []));
          return errorMessage(cause);
        }
      }),
    );
    // One folder that can be read does not hide why another cannot.
    setFailure(failures.find(Boolean) ?? "");
  }, []);
  // Listed when opened, and again when anything in a campaign changed.
  const openedKey = JSON.stringify(["", ...expanded]);
  useEffect(() => {
    void version;
    if (active) void read(JSON.parse(openedKey) as string[]);
  }, [active, read, openedKey, version]);
  const items = useMemo(() => fileItems(folders), [folders]);
  const branches = useMemo(
    () =>
      new Set([...folders.values()].flat().flatMap((entry) => (entry.directory ? entry.path : []))),
    [folders],
  );
  return (
    <>
      {failure && <ErrorNotice message={failure} />}
      {items?.length ? (
        <CarbonTree
          label="Workspace"
          size="sm"
          chevrons="end"
          items={items}
          expanded={expanded}
          onExpandedChange={setExpanded}
          selected={selected}
          onSelect={(path) => {
            if (!branches.has(path)) return onFile(path);
            setExpanded((now) => {
              const next = new Set(now);
              if (!next.delete(path)) next.add(path);
              return next;
            });
          }}
          onOpen={open.onOpen}
          selection={open.selection}
          onContextMenu={open.onContextMenu}
          emptyLabel="No files"
        />
      ) : (
        !failure && <p className="campaign-card-empty">{items ? "No files yet" : "Loading…"}</p>
      )}
      {open.menu}
    </>
  );
}
