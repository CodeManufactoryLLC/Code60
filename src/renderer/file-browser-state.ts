import { useEffect } from "react";
import type { FileDirectory, FilePreview } from "../bridge/index.js";
import { ScopeLifetime } from "./scope-lifetime.js";

/** Previews kept per Explorer; the least recently loaded is dropped first. */
const keptPreviewLimit = 20;

interface State {
  selected: string | null;
  expanded: string[];
  error: string;
}

/** Temporary Explorer state belongs to one project instance, not a path-keyed cache. */
export class FileBrowserState extends ScopeLifetime {
  private state: State = { selected: null, expanded: [], error: "" };
  private listeners = new Set<() => void>();
  // Insertion order is recency order: a preview that loads again moves to the end.
  private previews = new Map<string, FilePreview>();
  private directories: FileDirectory[] | undefined;
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<State>) {
    if (!this.capture()()) return;
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
  selectFile = (selected: string) => this.update({ selected });
  /** Remembers a file's loaded contents; a file that stops loading is forgotten. */
  keepPreview(preview: FilePreview) {
    this.previews.delete(preview.path);
    if (preview.text === null || preview.error || !this.capture()()) return;
    this.previews.set(preview.path, preview);
    for (const path of this.previews.keys()) {
      if (this.previews.size <= keptPreviewLimit) break;
      this.previews.delete(path);
    }
  }
  /** The contents `path` last loaded with in this Explorer, to show while they load again. */
  keptPreview(path: string): FilePreview | undefined {
    return this.previews.get(path);
  }
  /** Remembers the folders last listed, to show again while a new view of them is on its way. */
  keepDirectories(directories: FileDirectory[]) {
    if (this.capture()()) this.directories = directories;
  }
  keptDirectories(): FileDirectory[] | undefined {
    return this.directories;
  }
  override dispose() {
    super.dispose();
    this.previews.clear();
    this.directories = undefined;
  }
  setError = (error: string) => this.update({ error });
  setExpanded = (change: string[] | ((previous: string[]) => string[])) => {
    const expanded = typeof change === "function" ? change(this.state.expanded) : change;
    if (expanded.length > 63) {
      this.setError("Folder limit reached. Collapse a folder before expanding another.");
      return;
    }
    this.update({ expanded, error: "" });
  };
}

/**
 * The previewed file's last loaded contents while its current contents are on their way, so
 * returning to an open file shows it at once. Never another file's contents.
 */
export function useKeptPreview(
  owner: FileBrowserState,
  path: string | null,
  loaded: FilePreview | null | undefined,
): FilePreview | undefined {
  const current = loaded?.path === path ? loaded : undefined;
  useEffect(() => {
    if (current) owner.keepPreview(current);
  }, [owner, current]);
  return current || path === null ? undefined : owner.keptPreview(path);
}
