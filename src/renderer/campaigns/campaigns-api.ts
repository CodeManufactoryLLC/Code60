import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AnswerCampaign,
  AnswerCampaignRule,
  ApplicationClient,
  ArchiveCampaign,
  BriefCampaign,
  CampaignFile,
  CampaignFileEntry,
  CampaignFilesRequest,
  CampaignHtmlPreviewRequest,
  CampaignLimits,
  CampaignOpenWithAppsRequest,
  CampaignOpenWithRequest,
  CampaignSummary,
  CampaignTask,
  ConfirmCampaignAction,
  CreateCampaign,
  HtmlPreview,
  LimitCampaign,
  OpenWithApps,
  OpenWithOutcome,
  ReadCampaignFile,
  RefreshCampaign,
  RenameCampaign,
  SaveCampaignRule,
  SaveCampaignTask,
  VisitCampaign,
  WriteCampaignFile,
} from "../../bridge/index.js";
import { errorMessage } from "../error-message.js";

/** The campaigns plugin's methods. */
export interface CampaignsApi {
  listAll(databaseEpoch: number): Promise<CampaignSummary[]>;
  create(request: CreateCampaign): Promise<CampaignSummary>;
  rename(request: RenameCampaign): Promise<CampaignSummary>;
  archive(request: ArchiveCampaign): Promise<CampaignSummary>;
  files(request: CampaignFilesRequest): Promise<CampaignFileEntry[]>;
  readFile(request: ReadCampaignFile): Promise<CampaignFile>;
  openWithApps(request: CampaignOpenWithAppsRequest): Promise<OpenWithApps>;
  openWith(request: CampaignOpenWithRequest): Promise<OpenWithOutcome>;
  htmlPreview(request: CampaignHtmlPreviewRequest): Promise<HtmlPreview>;
  writeFile(request: WriteCampaignFile): Promise<CampaignFile>;
  saveTask(request: SaveCampaignTask): Promise<CampaignTask>;
  answer(request: AnswerCampaign): Promise<{ message: string }>;
  defaults(databaseEpoch: number): Promise<CampaignLimits>;
  setLimits(request: LimitCampaign): Promise<CampaignSummary>;
  refresh(request: RefreshCampaign): Promise<null>;
  visit(request: VisitCampaign): Promise<null>;
  brief(request: BriefCampaign): Promise<null>;
  confirm(request: ConfirmCampaignAction): Promise<{ message: string }>;
  saveRule(request: SaveCampaignRule): Promise<CampaignSummary>;
  answerRule(request: AnswerCampaignRule): Promise<CampaignSummary>;
}

const adapters = new WeakMap<object, CampaignsApi>();

/** Campaigns over `plugin-call`; one adapter per client, so views keep a stable api. */
export function campaignsApi(client: Pick<ApplicationClient, "pluginCall">): CampaignsApi {
  let api = adapters.get(client);
  if (!api) {
    api = {
      listAll: (databaseEpoch) => client.pluginCall("campaigns", "listAll", { databaseEpoch }),
      create: (request) => client.pluginCall("campaigns", "create", request),
      rename: (request) => client.pluginCall("campaigns", "rename", request),
      archive: (request) => client.pluginCall("campaigns", "archive", request),
      files: (request) => client.pluginCall("campaigns", "files", request),
      readFile: (request) => client.pluginCall("campaigns", "readFile", request),
      openWithApps: (request) => client.pluginCall("campaigns", "openWithApps", request),
      openWith: (request) => client.pluginCall("campaigns", "openWith", request),
      htmlPreview: (request) => client.pluginCall("campaigns", "htmlPreview", request),
      writeFile: (request) => client.pluginCall("campaigns", "writeFile", request),
      saveTask: (request) => client.pluginCall("campaigns", "saveTask", request),
      answer: (request) => client.pluginCall("campaigns", "answer", request),
      defaults: (databaseEpoch) => client.pluginCall("campaigns", "defaults", { databaseEpoch }),
      setLimits: (request) => client.pluginCall("campaigns", "setLimits", request),
      refresh: (request) => client.pluginCall("campaigns", "refresh", request),
      visit: (request) => client.pluginCall("campaigns", "visit", request),
      brief: (request) => client.pluginCall("campaigns", "brief", request),
      confirm: (request) => client.pluginCall("campaigns", "confirm", request),
      saveRule: (request) => client.pluginCall("campaigns", "saveRule", request),
      answerRule: (request) => client.pluginCall("campaigns", "answerRule", request),
    };
    adapters.set(client, api);
  }
  return api;
}

/** Any program may change a task file, so a shown list is read again this often (REQ-5.7). */
const POLL_MS = 4_000;

export interface CampaignList {
  /** Only a successful read at the current revision can establish absence. */
  current: boolean;
  /** Undefined until the first answer. */
  campaigns: readonly CampaignSummary[] | undefined;
  error: string;
  /** Goes up whenever the list changed or was asked for again. */
  version: number;
  refresh(): Promise<void>;
  saveTask(request: SaveCampaignTask): Promise<CampaignTask>;
}

/** Pull requests of the shown campaign are read from GitHub this often. */
const PULLS_MS = 60_000;

/** Keeps the shown campaign's pull requests current. A failed read leaves the last one shown. */
export function usePullRefresh(
  api: CampaignsApi,
  shown: { projectId: string; databaseEpoch: number; id: string } | undefined,
): void {
  const key = shown && JSON.stringify(shown);
  useEffect(() => {
    if (!key) return;
    const read = () => {
      if (document.visibilityState !== "hidden")
        void api.refresh(JSON.parse(key) as RefreshCampaign).catch(() => {});
    };
    read();
    const timer = setInterval(read, PULLS_MS);
    return () => clearInterval(timer);
  }, [api, key]);
}

/** The person is taken as still in the shown campaign when they did something this recently. */
const VISIT_MS = 60_000;
const SIGNS = ["pointerdown", "pointermove", "keydown", "focus"] as const;

/**
 * Tells Code60 when the person is in the shown campaign: on opening it, and while they use the
 * page. A page left open does not count, so coming back to it after hours still brings a brief.
 */
export function useVisits(
  api: CampaignsApi,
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
      void api.visit(JSON.parse(key) as VisitCampaign).catch(() => {});
    };
    here();
    for (const sign of SIGNS) window.addEventListener(sign, here, { passive: true });
    return () => {
      for (const sign of SIGNS) window.removeEventListener(sign, here);
    };
  }, [api, key]);
}

interface TaskWrite {
  campaign: string;
  saved: CampaignTask;
  previous: Pick<CampaignTask, "digest" | "modified">[];
}

/** Keep a write only while the list still shows a known, older file. A new
 * modification time can mean a real revert, even with the original digest.
 * Missing tasks (including unreadable ones) are never filled in by a read. */
function reconcileTasks(list: CampaignSummary[], pending: TaskWrite[]) {
  const writes: TaskWrite[] = [];
  if (!pending.length) return { list, writes };
  const visible = list.map((campaign) => {
    const tasks = campaign.tasks.map((task) => {
      const write = pending.find(
        (entry) => entry.campaign === campaign.id && entry.saved.task.id === task.task.id,
      );
      if (
        !write ||
        task.modified >= write.saved.modified ||
        !write.previous.some(
          ({ digest, modified }) => digest === task.digest && modified === task.modified,
        )
      )
        return task;
      writes.push(write);
      return write.saved;
    });
    return { ...campaign, tasks };
  });
  return { list: visible, writes };
}

/** Every known project's campaigns, kept current while `shown`. */
export function useCampaigns(
  api: CampaignsApi,
  databaseEpoch: number | undefined,
  revision: number,
  shown: boolean,
): CampaignList {
  const [state, setState] = useState<{
    epoch?: number | undefined;
    revision?: number;
    list?: readonly CampaignSummary[];
    error: string;
    version: number;
    text: string;
    writes: TaskWrite[];
  }>({ error: "", version: 0, text: "", writes: [] });
  const latest = useRef({ databaseEpoch, revision });
  latest.current = { databaseEpoch, revision };
  const serial = useRef(0);
  const load = useCallback(async () => {
    const { databaseEpoch: epoch, revision } = latest.current;
    if (epoch === undefined) return;
    const ticket = ++serial.current;
    const current = () =>
      ticket === serial.current &&
      epoch === latest.current.databaseEpoch &&
      revision === latest.current.revision;
    try {
      const list = await api.listAll(epoch);
      if (!current()) return;
      setState((now) => {
        const { list: visible, writes } = reconcileTasks(
          list,
          now.epoch === epoch ? now.writes : [],
        );
        const text = JSON.stringify(visible);
        // An unchanged answer keeps its identity, so polling never re-renders the tree.
        if (epoch === now.epoch && text === now.text)
          return now.error || now.revision !== revision || writes.length !== now.writes.length
            ? { ...now, revision, writes, error: "" }
            : now;
        return {
          epoch,
          revision,
          list: visible,
          text,
          writes,
          error: "",
          version: now.version + 1,
        };
      });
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
    current: state.epoch === databaseEpoch && state.revision === revision && !state.error,
    campaigns: state.epoch === databaseEpoch ? state.list : undefined,
    error: state.error,
    version: state.version,
    refresh: load,
    saveTask: async (request) => {
      const saved = await api.saveTask(request);
      if (latest.current.databaseEpoch !== request.databaseEpoch) return saved;
      // Publish the acknowledgement before starting a read. load takes a fresh
      // ticket synchronously, retiring any poll that began before this write.
      setState((now) => {
        const campaign = now.list?.find(
          (entry) => entry.id === request.id && entry.projectId === request.projectId,
        );
        if (!now.list || !campaign || now.epoch !== request.databaseEpoch) return now;
        const id = saved.task.id;
        const before = campaign.tasks.find(({ task }) => task.id === id);
        // A concurrent read may already show a different edit or lost access.
        if (
          before?.digest !== request.expected ||
          (before && before.modified > saved.modified) ||
          campaign.unreadable.some((entry) => entry.id === id)
        )
          return now;
        const tasks = before
          ? campaign.tasks.map((entry) => (entry === before ? saved : entry))
          : [...campaign.tasks, saved];
        const list = now.list.map((entry) => (entry === campaign ? { ...entry, tasks } : entry));
        const prior = now.writes.find(
          (write) => write.campaign === campaign.id && write.saved.task.id === id,
        );
        const writes = now.writes.filter((write) => write !== prior);
        if (before) {
          const previous = [
            ...(prior?.previous ?? []),
            { digest: before.digest, modified: before.modified },
          ];
          writes.push({ campaign: campaign.id, previous, saved });
        }
        return { ...now, list, writes, text: JSON.stringify(list), version: now.version + 1 };
      });
      await load();
      return saved;
    },
  };
}
