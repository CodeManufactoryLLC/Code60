import {
  Button,
  Link,
  MenuButton,
  MenuItem,
  Search,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  TextArea,
  TextInput,
} from "@carbon/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  CapabilityFileAction,
  CapabilityFilesResult,
  SpecIdentity,
} from "../../../bridge/index.js";
import {
  ChatMarkdown,
  ErrorNotice,
  errorMessage,
  FolderOpen,
  formatDateTime,
  useDialogMenuTarget,
} from "../../kit.js";
import type { SpecsApi } from "./specs-api.js";

type Draft = { text: string; expected: string | null };
type File = NonNullable<CapabilityFilesResult["file"]>;
type Focus = { specId: string; path: string; capability: string };
const parent = (path: string) => path.split("/").slice(0, -1).join("/");
const leaf = (path: string) => path.split("/").at(-1);
/** Duplicate titles are allowed. Match the folder's stable ID when a search is ambiguous. */
function distinguishOwners(result: CapabilityFilesResult): CapabilityFilesResult {
  const owners = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const { capability, specId, duplicateTitle } of result.entries) {
    if (duplicateTitle) duplicates.add(capability);
    if (owners.has(capability) && owners.get(capability) !== specId) duplicates.add(capability);
    owners.set(capability, specId);
  }
  if (!duplicates.size) return result;
  return {
    ...result,
    entries: result.entries.map((entry) =>
      duplicates.has(entry.capability)
        ? { ...entry, capability: entry.capability + " (" + entry.specId + ")" }
        : entry,
    ),
  };
}
export function CapabilityFiles({
  api,
  project,
  id,
  title,
  drafts,
  initialFile,
  notify,
}: {
  api: Pick<SpecsApi, "files" | "reveal" | "openWebLink">;
  project: SpecIdentity;
  id: string;
  title: string;
  drafts: Map<string, Draft>;
  initialFile?: string | undefined;
  notify?: ((text: string, ownerId: string) => Promise<void>) | undefined;
}) {
  const home = { specId: id, path: "", capability: title };
  const { ref, menuProps } = useDialogMenuTarget();
  const [location, setLocation] = useState<Focus>(home);
  const [file, setFile] = useState<File>();
  const [items, setItems] = useState<CapabilityFilesResult>();
  const [draft, setDraft] = useState<Draft>();
  const [action, setAction] = useState<"file" | "folder" | "rename" | "notify" | "history">();
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const seq = useRef(0);
  const { specId, path, capability } = location;
  const key = (target: Focus) =>
    JSON.stringify([project.databaseEpoch, project.projectId, target.specId, target.path]);
  const call = (operation: CapabilityFileAction) => {
    if (!api.files) throw new Error("Files are unavailable.");
    return api.files({ ...project, operation });
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await fn();
    } catch (cause) {
      setError(errorMessage(cause, "Could not open the file."));
    } finally {
      setBusy(false);
    }
  };
  const show = async (target: Focus, directory = true, search = "") => {
    const ticket = ++seq.current;
    const data = await call(
      search
        ? { action: "search", query: search }
        : { action: directory ? "list" : "read", specId: target.specId, path: target.path },
    );
    if (ticket !== seq.current) return;
    setLocation(target);
    setSubmitted(search);
    setItems(data);
    setFile(data.file);
    setDraft(directory ? undefined : drafts.get(key(target)));
    setQuery(search);
    setAction(undefined);
    setName("");
  };
  const more = () =>
    void run(async () => {
      if (!items?.nextCursor || busy || submitted !== query.trim()) return;
      const ticket = ++seq.current;
      const page = await call({ action: "search", query: submitted, cursor: items.nextCursor });
      if (ticket !== seq.current) return;
      setItems({
        ...page,
        incomplete: items.incomplete || page.incomplete,
        entries: [...items.entries, ...page.entries],
      });
    });
  const shown = items && submitted ? distinguishOwners(items) : items;
  const go = (target: Focus, directory = true) => void run(() => show(target, directory));
  const showHome = useEffectEvent(() =>
    initialFile ? go({ ...home, path: initialFile }, false) : go(home),
  );
  useEffect(() => {
    showHome();
    return () => {
      seq.current++;
    };
  }, []);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const refresh = () => {
      if (!busy && !draft && !action && !query) go(location, !file);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  });
  const edit = (value: Draft | undefined) => {
    setDraft(value);
    if (value) drafts.set(key(location), value);
    else drafts.delete(key(location));
  };
  const save = () =>
    void run(async () => {
      if (!draft || busy) return;
      const result = await call({ action: "write", specId, path, ...draft });
      setFile(result.file);
      edit(undefined);
      setStatus("Saved");
    });
  const submit = () =>
    void run(async () => {
      if (action === "notify") {
        if (!notify || !file) throw new Error("The Work Owner is unavailable.");
        const current = await call({ action: "read", specId, path });
        if (current.file?.digest !== file.digest)
          throw new Error("This file changed. Review the current file before notifying.");
        await notify(
          [capability + " / " + path, "Capability " + specId, name].filter(Boolean).join("\n"),
          specId,
        );
        setStatus("Sent to the Work Owner.");
        setAction(undefined);
        return;
      }
      const newPath = [action === "rename" ? parent(path) : path, name].filter(Boolean).join("/");
      if (!name.trim() || name.includes("/") || name.includes("\\"))
        throw new Error("Enter a name without slashes.");
      if (action === "folder") {
        await call({ action: "folder", specId, path: newPath });
        await show(location);
        return;
      }
      if (action === "rename" && file) {
        await call({
          action: "move",
          specId,
          path,
          destination: specId,
          to: newPath,
          expected: file.digest,
        });
        await show({ ...location, path: newPath }, false);
        return;
      }
      await call({ action: "write", specId, path: newPath, text: "", expected: null });
      await show({ ...location, path: newPath }, false);
    });
  const directory = file ? parent(path) : path;
  const open = (kind: typeof action) => {
    setName(kind === "rename" ? (leaf(path) ?? "") : "");
    setAction(kind);
  };
  return (
    <section ref={ref} className="capability-files" aria-label="Capability files">
      <div className="capability-toolbar capability-path">
        <nav aria-label="File location">
          {specId === id && !path && !query ? (
            <strong>Files</strong>
          ) : (
            <Link
              href="#"
              onClick={(e) => {
                e.preventDefault();
                go(home);
              }}
            >
              Files
            </Link>
          )}
          {(specId !== id || capability !== title) && (
            <Button kind="ghost" size="sm" onClick={() => go({ ...location, path: "" })}>
              {capability}
            </Button>
          )}
          {directory
            .split("/")
            .filter(Boolean)
            .map((part, i, parts) => (
              <Button
                key={parts.slice(0, i + 1).join("/")}
                kind="ghost"
                size="sm"
                onClick={() => go({ ...location, path: parts.slice(0, i + 1).join("/") })}
              >
                / {part}
              </Button>
            ))}
          {file && <strong>/ {leaf(path)}</strong>}
        </nav>
        {api.reveal && items && (
          <Button
            kind="ghost"
            renderIcon={FolderOpen}
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.reveal?.({ ...project, id: specId, path });
              })
            }
          >
            {items.label}
          </Button>
        )}
      </div>
      {error && <ErrorNotice message={error} />}
      <div role="status">
        {status}
        {items?.incomplete && "Some files are unavailable. Try again after restoring access."}
      </div>
      {!file && !action && (
        <div className="capability-toolbar capability-directory">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void run(() => show(location, true, query.trim()));
            }}
          >
            <Search
              id="capability-search"
              labelText="Search all project capabilities"
              size="md"
              closeButtonLabelText="Clear search"
              placeholder="Search all capabilities"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onClear={() => go(location)}
            />
          </form>
          <MenuButton
            {...menuProps}
            label="New"
            size="md"
            menuAlignment="bottom-end"
            disabled={busy}
          >
            <MenuItem label="New file" onClick={() => open("file")} />
            <MenuItem label="New folder" onClick={() => open("folder")} />
          </MenuButton>
        </div>
      )}
      {file && !draft && !action && (
        <div className="capability-toolbar">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => edit({ text: file.text, expected: file.digest })}
          >
            Edit
          </Button>
          {notify && (
            <Button kind="ghost" size="sm" disabled={busy} onClick={() => open("notify")}>
              Notify Work Owner
            </Button>
          )}
          <MenuButton
            {...menuProps}
            label="More"
            kind="ghost"
            size="sm"
            menuAlignment="bottom-end"
            disabled={busy}
          >
            <MenuItem label="Rename" onClick={() => open("rename")} />
            <MenuItem
              label="Version history"
              onClick={() =>
                void run(async () => {
                  setItems(await call({ action: "history", specId, path }));
                  open("history");
                })
              }
            />
          </MenuButton>
        </div>
      )}
      {action && action !== "history" && (
        <form
          className="capability-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <TextInput
            id="capability-name"
            labelText={
              action === "notify"
                ? "Message (optional)"
                : action === "folder"
                  ? "Folder name"
                  : "File name"
            }
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button size="sm" type="submit" disabled={busy}>
            {action === "notify" ? "Send" : action === "rename" ? "Rename" : "Create"}
          </Button>
          <Button type="button" kind="ghost" size="sm" onClick={() => setAction(undefined)}>
            Cancel
          </Button>
        </form>
      )}
      {action === "history" && file && (
        <>
          <Button kind="ghost" size="sm" onClick={() => open(undefined)}>
            Back to file
          </Button>
          {items?.history?.length ? (
            items.history.map((entry) => (
              <details key={entry.at + entry.author}>
                <summary>
                  {entry.author} · {formatDateTime(entry.at)}
                </summary>
                <pre>{entry.text}</pre>
                <Button
                  kind="secondary"
                  size="sm"
                  onClick={() => {
                    edit({ text: entry.text, expected: file.digest });
                    open(undefined);
                  }}
                >
                  Restore as draft
                </Button>
              </details>
            ))
          ) : (
            <p>No earlier saves recorded.</p>
          )}
        </>
      )}
      {draft ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <TextArea
            id="capability-text"
            labelText={path}
            rows={14}
            disabled={busy}
            value={draft.text}
            onChange={(e) => edit({ ...draft, text: e.target.value })}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                save();
              }
            }}
          />
          <div className="capability-toolbar">
            <Button type="submit" disabled={busy}>
              Save
            </Button>
            <Button kind="ghost" onClick={() => edit(undefined)}>
              Cancel
            </Button>
            {error && (
              <Button kind="secondary" onClick={() => go(location, false)}>
                Compare with disk
              </Button>
            )}
          </div>
          {file && file.digest !== draft.expected && (
            <>
              <h3>Current file on disk</h3>
              <pre>{file.text}</pre>
              <Button kind="tertiary" onClick={() => edit({ ...draft, expected: file.digest })}>
                Use my draft
              </Button>
            </>
          )}
        </form>
      ) : file ? (
        action !== "history" &&
        (path.endsWith(".md") ? (
          <ChatMarkdown text={file.text} openLink={api.openWebLink} />
        ) : (
          <pre>{file.text}</pre>
        ))
      ) : (
        <TableContainer>
          <Table size="md" aria-label="Capability files">
            <TableHead>
              <TableRow>
                <TableHeader>Name</TableHeader>
                <TableHeader>Modified</TableHeader>
                {api.reveal && (
                  <TableHeader>
                    <span className="sr-only">File actions</span>
                  </TableHeader>
                )}
              </TableRow>
            </TableHead>
            <TableBody>
              {shown?.entries.map((entry) => (
                <TableRow key={entry.specId + entry.path}>
                  <TableCell>
                    <Link
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        go(entry, entry.directory);
                      }}
                    >
                      {entry.specId !== id || query
                        ? entry.capability + " / " + entry.path
                        : leaf(entry.path)}
                      {entry.directory ? "/" : ""}
                    </Link>
                    {entry.excerpt && <p>{entry.excerpt}</p>}
                  </TableCell>
                  <TableCell>{formatDateTime(entry.modified)}</TableCell>
                  {api.reveal && (
                    <TableCell>
                      <Button
                        kind="ghost"
                        size="sm"
                        disabled={busy}
                        aria-label={shown.label + " · " + entry.capability + " / " + entry.path}
                        onClick={() =>
                          void run(async () => {
                            await api.reveal?.({ ...project, id: entry.specId, path: entry.path });
                          })
                        }
                      >
                        {shown.label}
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
              {items && !items.entries.length && !items.nextCursor && !items.incomplete && (
                <TableRow>
                  <TableCell colSpan={api.reveal ? 3 : 2}>
                    {query ? "No matching files." : "This folder is empty."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {items?.nextCursor && submitted === query.trim() && (
        <Button kind="ghost" size="sm" disabled={busy} onClick={more}>
          {items.entries.length ? "Show more results" : "Continue search"}
        </Button>
      )}
    </section>
  );
}
