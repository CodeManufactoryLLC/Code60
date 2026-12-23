import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AnswerWorkstream,
  ApplicationClient,
  ArchiveWorkstream,
  BriefWorkstream,
  ConfirmWorkstreamAction,
  CreateWorkstream,
  LimitWorkstream,
  ReadWorkstreamFile,
  RefreshWorkstream,
  RenameWorkstream,
  SaveWorkstreamTask,
  VisitWorkstream,
  WorkstreamFile,
  WorkstreamFileEntry,
  WorkstreamFilesRequest,
  WorkstreamLimits,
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
  defaults(databaseEpoch: number): Promise<WorkstreamLimits>;
  setLimits(request: LimitWorkstream): Promise<WorkstreamSummary>;
  refresh(request: RefreshWorkstream): Promise<null>;
  visit(request: VisitWorkstream): Promise<null>;
  brief(request: BriefWorkstream): Promise<null>;
  confirm(request: ConfirmWorkstreamAction): Promise<{ message: string }>;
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
      defaults: (databaseEpoch) => client.pluginCall("workstreams", "defaults", { databaseEpoch }),
      setLimits: (request) => client.pluginCall("workstreams", "setLimits", request),
      refresh: (request) => client.pluginCall("workstreams", "refresh", request),
      visit: (request) => client.pluginCall("workstreams", "visit", request),
      brief: (request) => client.pluginCall("workstreams", "brief", request),
      confirm: (request) => client.pluginCall("workstreams", "confirm", request),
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

/** Pull requests of the shown workstream are read from GitHub this often. */
const PULLS_MS = 60_000;

/** Keeps the shown workstream's pull requests current. A failed read leaves the last one shown. */
export function usePullRefresh(
  api: WorkstreamsApi,
  shown: { projectId: string; databaseEpoch: number; id: string } | undefined,
): void {
  const key = shown && JSON.stringify(shown);
  useEffect(() => {
    if (!key) return;
    const read = () => {
      if (document.visibilityState !== "hidden")
        void api.refresh(JSON.parse(key) as RefreshWorkstream).catch(() => {});
    };
    read();
    const timer = setInterval(read, PULLS_MS);
    return () => clearInterval(timer);
  }, [api, key]);
}

/** The person is taken as still in the shown workstream when they did something this recently. */
const VISIT_MS = 60_000;
const SIGNS = ["pointerdown", "pointermove", "keydown", "focus"] as const;

/**
 * Tells Code60 when the person is in the shown workstream: on opening it, and while they use the
 * page. A page left open does not count, so coming back to it after hours still brings a brief.
 */
export function useVisits(
  api: WorkstreamsApi,
  shown: { projectId: string; databaseEpoch: number; id: string } | undefined,
): void {
  const key = shown && JSON.stringify(shown);
  useEffect(() => {
    if (!key) return;
    let last = Number.NEGATIVE_INFINITY;
    const here = () => {
      const now = Date.now();
      if (document.visibilityState === "hidden" || now - last < VISIT_MS) return;
      last = now;
      void api.visit(JSON.parse(key) as VisitWorkstream).catch(() => {});
    };
    here();
    for (const sign of SIGNS) window.addEventListener(sign, here, { passive: true });
    return () => {
      for (const sign of SIGNS) window.removeEventListener(sign, here);
    };
  }, [api, key]);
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

/**
 * The GitHub repository of a known project as `owner/name`, read once for each project asked
 * about. Undefined while it is not asked for, not read yet, or GitHub does not give one.
 */
export function useRepository(
  client: Pick<ApplicationClient, "githubProjects">,
  wanted: { projectId: string; databaseEpoch: number } | undefined,
): string | undefined {
  const [found, setFound] = useState<{ key: string; repository: string }>();
  const key = wanted ? JSON.stringify(wanted) : "";
  useEffect(() => {
    if (!key || !client.githubProjects) return;
    let live = true;
    const { projectId, databaseEpoch } = JSON.parse(key) as NonNullable<typeof wanted>;
    void client
      .githubProjects({ projectIds: [projectId], databaseEpoch })
      .then(({ projects }) => {
        const repository = projects[0]?.repository;
        if (live && repository)
          setFound({ key, repository: `${repository.owner}/${repository.name}` });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [client, key]);
  return found?.key === key ? found.repository : undefined;
}
