import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
  CampaignFile,
  CampaignFileEntry,
  FileDirectory,
  FilePreview,
} from "../../bridge/index.js";
import { errorMessage } from "../error-message.js";
import { FileBrowserState, useKeptPreview } from "../file-browser-state.js";
import type { FileBrowser } from "../files.js";
import type { TreeOpener } from "../tree-open-model.js";
import { fileName, workspaceEntries } from "./campaign-model.js";

/** A campaign's workspace folder as the Workspace tab of its Work Owner or assistant reads it. */
export interface WorkspaceSource {
  /** Names the campaign: its tree, selection and previews belong to it alone. */
  key: string;
  title: string;
  /** Read the shown folders or file again when this goes up. */
  version: number;
  list(path: string): Promise<CampaignFileEntry[]>;
  read(path: string): Promise<CampaignFile>;
  /** Open and Open with for the rows. */
  opener?: TreeOpener | undefined;
}

/** One listed workspace folder, as the File Explorer's tree lists a project folder. */
export function workspaceDirectory(
  path: string,
  entries: readonly CampaignFileEntry[],
): FileDirectory {
  return {
    path,
    entries: workspaceEntries(path, entries).map((entry) => ({
      path: entry.path,
      name: fileName(entry.path),
      kind: entry.directory ? "directory" : "file",
    })),
    error: null,
    truncated: false,
  };
}

/** A workspace file as the File Explorer's preview shows a project file. */
export function workspacePreview(file: CampaignFile): FilePreview {
  return {
    path: file.path,
    text: file.text,
    size: new TextEncoder().encode(file.text).length,
    modifiedAt: file.modified,
    error: null,
  };
}

/** The root and every expanded folder whose parents are all expanded too. */
export function shownFolders(expanded: readonly string[]): string[] {
  return [
    "",
    ...expanded.filter((path) => {
      const parts = path.split("/");
      return parts
        .slice(0, -1)
        .every((_, index) => expanded.includes(parts.slice(0, index + 1).join("/")));
    }),
  ];
}

/** Whether two lists hold the same items in the same order. */
export const sameItems = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((each, at) => each === b[at]);

/**
 * The list it is given, or the one it gave last time while that holds the same items in the same
 * order, so an effect that depends on it runs again only when its items change. The last list is
 * state, set while rendering only when the items change, as React allows for a value derived
 * from the previous render; render writes no ref.
 */
function useSameList(list: readonly string[]): readonly string[] {
  const [kept, setKept] = useState(list);
  const same = sameItems(kept, list);
  if (!same) setKept(list);
  return same ? kept : list;
}

/**
 * A campaign's workspace as a `FileBrowser`, so the chat's File Explorer tree, settings and
 * preview show it as they show the project. Lists the shown folders while the tree shows, reads
 * the previewed file while it shows, and both again when the campaign changes. Each chat
 * (`chat`) keeps its own selection and open folders while its Sidecar panel is kept
 * (`retained`), as its Explorer does; the shown chat's are always kept.
 */
export function useWorkspaceFiles(
  source: WorkspaceSource | undefined,
  active: boolean,
  preview: string | null,
  chat = "",
  retained: readonly string[] = [],
): FileBrowser {
  const key = source ? JSON.stringify([chat, source.key]) : "";
  const states = useRef(new Map<string, { chat: string; state: FileBrowserState }>());
  const owner = useMemo(() => {
    let entry = states.current.get(key);
    if (!entry) {
      entry = { chat, state: new FileBrowserState(`workspace:${key}`) };
      entry.state.activate();
      states.current.set(key, entry);
    }
    return entry.state;
  }, [key, chat]);
  // A chat whose panel is gone, or the chat on show's earlier campaign, keeps nothing.
  const kept = useSameList(retained);
  useEffect(() => {
    const keep = new Set(kept);
    for (const [each, entry] of states.current)
      if (each !== key && (entry.chat === chat || !keep.has(entry.chat))) {
        entry.state.dispose();
        states.current.delete(each);
      }
  }, [key, chat, kept]);
  useLayoutEffect(() => {
    const all = states.current;
    return () => {
      for (const { state } of all.values()) state.dispose();
      all.clear();
    };
  }, []);
  const state = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  const latest = useRef(source);
  latest.current = source;
  const [listing, setListing] = useState<{ key: string; directories: FileDirectory[] }>();
  const [loaded, setLoaded] = useState<{ key: string; preview: FilePreview }>();
  const version = source?.version ?? 0;
  const enabled = !!source && active;
  const folders = useSameList(shownFolders(state.expanded));
  useEffect(() => {
    void version;
    const current = latest.current;
    if (!enabled || preview !== null || !current) return;
    let alive = true;
    void Promise.all(
      folders.map(async (path): Promise<FileDirectory> => {
        try {
          return workspaceDirectory(path, await current.list(path));
        } catch (cause) {
          return { path, entries: [], error: errorMessage(cause), truncated: false };
        }
      }),
    ).then((directories) => {
      if (alive) setListing({ key, directories });
    });
    return () => {
      alive = false;
    };
  }, [enabled, preview, folders, version, key]);
  useEffect(() => {
    void version;
    const current = latest.current;
    if (!enabled || preview === null || !current) return;
    let alive = true;
    void current.read(preview).then(
      (file) => {
        if (alive) setLoaded({ key, preview: workspacePreview(file) });
      },
      (cause: unknown) => {
        if (alive)
          setLoaded({
            key,
            preview: {
              path: preview,
              text: null,
              size: null,
              modifiedAt: null,
              error: errorMessage(cause),
            },
          });
      },
    );
    return () => {
      alive = false;
    };
  }, [enabled, preview, version, key]);
  const directories = listing?.key === key ? listing.directories : [];
  const shown = loaded?.key === key && loaded.preview.path === preview ? loaded.preview : null;
  const keptPreview = useKeptPreview(owner, preview, enabled ? shown : null);
  return {
    root: source?.key ?? null,
    preview,
    kept: keptPreview,
    selectedFile: state.selected,
    expanded: state.expanded,
    setExpanded: owner.setExpanded,
    files: enabled ? { directories, preview: shown } : null,
    directories,
    roots: source ? [{ path: source.key, label: `Workspace: ${source.title}` }] : [],
    selectFile: owner.selectFile,
    error: state.error,
    loading: enabled && preview === null && listing?.key !== key,
    workspace: `workspace:${key}`,
  };
}
