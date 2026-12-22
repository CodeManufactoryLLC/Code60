import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AnswerWorkstream,
  ApplicationClient,
  ArchiveWorkstream,
  CreateWorkstream,
  ReadWorkstreamFile,
  RenameWorkstream,
  SaveWorkstreamTask,
  WorkstreamFile,
  WorkstreamFileEntry,
  WorkstreamFilesRequest,
  WorkstreamSummary,
  WorkstreamTask,
  WriteWorkstreamFile,
} from "../../bridge/index.js";
import { errorMessage } from "../error-message.js";

/** The workstreams plugin's methods. */
export interface WorkstreamsApi {
  listAll(databaseEpoch: number): Promise<WorkstreamSummary[]>;
  create(request: CreateWorkstream): Promise<WorkstreamSummary>;
  rename(request: RenameWorkstream): Promise<WorkstreamSummary>;
  archive(request: ArchiveWorkstream): Promise<WorkstreamSummary>;
  files(request: WorkstreamFilesRequest): Promise<WorkstreamFileEntry[]>;
  readFile(request: ReadWorkstreamFile): Promise<WorkstreamFile>;
  writeFile(request: WriteWorkstreamFile): Promise<WorkstreamFile>;
  saveTask(request: SaveWorkstreamTask): Promise<WorkstreamTask>;
  answer(request: AnswerWorkstream): Promise<{ message: string }>;
}

const adapters = new WeakMap<object, WorkstreamsApi>();

/** Workstreams over `plugin-call`; one adapter per client, so views keep a stable api. */
export function workstreamsApi(client: Pick<ApplicationClient, "pluginCall">): WorkstreamsApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      listAll: (databaseEpoch) => client.pluginCall("workstreams", "listAll", { databaseEpoch }),
      create: (request) => client.pluginCall("workstreams", "create", request),
      rename: (request) => client.pluginCall("workstreams", "rename", request),
      archive: (request) => client.pluginCall("workstreams", "archive", request),
      files: (request) => client.pluginCall("workstreams", "files", request),
      readFile: (request) => client.pluginCall("workstreams", "readFile", request),
      writeFile: (request) => client.pluginCall("workstreams", "writeFile", request),
      saveTask: (request) => client.pluginCall("workstreams", "saveTask", request),
      answer: (request) => client.pluginCall("workstreams", "answer", request),
    };
    adapters.set(client, api);
  }
  return api;
}

/** Any program may change a task file, so a shown list is read again this often (REQ-5.7). */
const POLL_MS = 4_000;

export interface WorkstreamList {
  /** Undefined until the first answer. */
  workstreams: readonly WorkstreamSummary[] | undefined;
  error: string;
  /** Goes up whenever the list changed or was asked for again. */
  version: number;
  refresh(): Promise<void>;
}

/** Every known project's workstreams, kept current while `shown`. */
export function useWorkstreams(
  api: WorkstreamsApi,
  databaseEpoch: number | undefined,
  revision: number,
  shown: boolean,
): WorkstreamList {
  const [state, setState] = useState<{
    epoch?: number | undefined;
    list?: readonly WorkstreamSummary[];
    error: string;
    version: number;
  }>({ error: "", version: 0 });
  const latest = useRef(databaseEpoch);
  latest.current = databaseEpoch;
  const last = useRef("");
  const serial = useRef(0);
  const load = useCallback(async () => {
    const epoch = latest.current;
    if (epoch === undefined) return;
    const ticket = ++serial.current;
    const current = () => ticket === serial.current && epoch === latest.current;
    try {
      const list = await api.listAll(epoch);
      if (!current()) return;
      const text = JSON.stringify([epoch, list]);
      // An unchanged answer keeps its identity, so polling never re-renders the tree.
      if (text === last.current) {
        setState((now) => (now.error ? { ...now, error: "" } : now));
        return;
      }
      last.current = text;
      setState((now) => ({ epoch, list, error: "", version: now.version + 1 }));
    } catch (cause) {
      if (current()) setState((now) => ({ ...now, error: errorMessage(cause) }));
    }
  }, [api]);
  useEffect(() => {
    void revision;
    if (!shown || databaseEpoch === undefined) return;
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load, shown, databaseEpoch, revision]);
  return {
    workstreams: state.epoch === databaseEpoch ? state.list : undefined,
    error: state.error,
    version: state.version,
    refresh: load,
  };
}
