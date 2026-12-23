import { createHash } from "node:crypto";
import type {
  GithubChecks,
  WorkstreamActionKind,
  WorkstreamActionStatus,
} from "../../../bridge/index.js";
import type { PluginStore } from "../store.js";
import type { PullTold } from "./pull-news.js";

/** What one action does, kept so that a confirmation or a restart acts on exactly it. */
export type DeliveryRequest =
  | { kind: "push"; branch: string; commit: string; force?: boolean | undefined }
  | {
      kind: "open";
      branch: string;
      commit: string;
      base: string;
      title: string;
      body: string;
      taskId?: string | undefined;
    }
  | { kind: "edit"; number: number; title?: string | undefined; body?: string | undefined }
  | { kind: "comment"; number: number; target: "pull" | "issue"; body: string }
  | { kind: "rerun"; number: number; commit: string }
  | { kind: "state"; number: number; target: "pull" | "issue"; state: "open" | "closed" }
  | {
      kind: "merge";
      number: number;
      commit: string;
      method: "merge" | "squash" | "rebase";
      /** The pull request's title, for the person. */
      title?: string | undefined;
      /** Where it is, for one the workstream did not make: it is on record once merged. */
      from?: { repository: string; branch: string; base: string } | undefined;
    }
  | { kind: "review"; branch: string; commit: string; base: string; title: string };

export interface DeliveryAction {
  id: string;
  request: DeliveryRequest;
  status: WorkstreamActionStatus;
  /** What came of it, in words. */
  detail?: string;
  /** For a finished review. */
  decision?: "approve" | "changes" | "blocked";
  createdAt: string;
  updatedAt: string;
}

export interface PullRecord {
  repository: string;
  number: number;
  branch: string;
  base: string;
  title: string;
  head: string;
  state: "open" | "queued" | "merged" | "closed";
  checks?: Pick<GithubChecks, "state" | "total" | "failed" | "pending"> | undefined;
  openedOutside: boolean;
  mergedOutside: boolean;
  taskId?: string | undefined;
  /** When GitHub says it was merged; absent for one saved merged before this was kept. */
  mergedAt?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export const DELIVERY_TABLES =
  "CREATE TABLE IF NOT EXISTS code60_workstream_actions (" +
  "id TEXT PRIMARY KEY, workstream_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, " +
  "request TEXT NOT NULL, status TEXT NOT NULL, detail TEXT, decision TEXT, " +
  "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
  "CREATE INDEX IF NOT EXISTS code60_workstream_actions_owner " +
  "ON code60_workstream_actions (workstream_id, status);" +
  "CREATE TABLE IF NOT EXISTS code60_workstream_pulls (" +
  "workstream_id TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, " +
  "branch TEXT NOT NULL, base TEXT NOT NULL, title TEXT NOT NULL, head TEXT NOT NULL, " +
  "state TEXT NOT NULL, checks TEXT, opened_outside INTEGER NOT NULL, " +
  "merged_outside INTEGER NOT NULL, task_id TEXT, created_at TEXT NOT NULL, " +
  "updated_at TEXT NOT NULL, PRIMARY KEY (workstream_id, repository, number))";

/** Two actions with the same kind and target are the same step, so the newer one replaces it. */
function targetOf(request: DeliveryRequest): string {
  if ("branch" in request) return request.branch;
  if (request.kind !== "comment") return `#${request.number}`;
  // Two comments on one pull request are two steps.
  return `#${request.number}:${createHash("sha256").update(request.body).digest("hex")}`;
}

const readAction = (row: Record<string, unknown>): DeliveryAction => ({
  id: String(row.id),
  request: JSON.parse(String(row.request)) as DeliveryRequest,
  status: String(row.status) as WorkstreamActionStatus,
  ...(row.detail === null ? {} : { detail: String(row.detail) }),
  ...(row.decision === null
    ? {}
    : { decision: String(row.decision) as NonNullable<DeliveryAction["decision"]> }),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
});
const readPull = (row: Record<string, unknown>): PullRecord => ({
  repository: String(row.repository),
  number: Number(row.number),
  branch: String(row.branch),
  base: String(row.base),
  title: String(row.title),
  head: String(row.head),
  state: String(row.state) as PullRecord["state"],
  ...(row.checks === null
    ? {}
    : { checks: JSON.parse(String(row.checks)) as NonNullable<PullRecord["checks"]> }),
  openedOutside: Number(row.opened_outside) === 1,
  mergedOutside: Number(row.merged_outside) === 1,
  ...(row.task_id === null ? {} : { taskId: String(row.task_id) }),
  ...(typeof row.merged_at === "string" ? { mergedAt: row.merged_at } : {}),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
});

/** One workstream's actions on GitHub and its pull requests. */
export function deliveryStore(store: PluginStore, workstream: string) {
  const select = (where: string, ...values: (string | number)[]) =>
    store
      .all(
        `SELECT * FROM code60_workstream_actions WHERE workstream_id = ? AND ${where}`,
        workstream,
        ...values,
      )
      .map(readAction);
  return {
    action: (id: string) => select("id = ?", id)[0],
    waiting: () => select("status = 'waiting' ORDER BY created_at, rowid"),
    /** Actions whose outcome is not known. */
    open: () => select("status IN ('started', 'unknown') ORDER BY created_at, rowid"),
    recent: (limit: number) => select("1 = 1 ORDER BY updated_at DESC, rowid DESC LIMIT ?", limit),
    /** Finished reviews of a branch, newest first. */
    reviews: (branch: string) =>
      select(
        "kind = 'review' AND target = ? AND status = 'done' ORDER BY updated_at DESC, rowid DESC",
        branch,
      ),
    add: (action: DeliveryAction) =>
      store.run(
        "INSERT INTO code60_workstream_actions (id, workstream_id, kind, target, request, " +
          "status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        action.id,
        workstream,
        action.request.kind satisfies WorkstreamActionKind,
        targetOf(action.request),
        JSON.stringify(action.request),
        action.status,
        action.createdAt,
        action.updatedAt,
      ),
    /** An action the agent asked for again takes the place of the one still waiting. */
    replace: (request: DeliveryRequest, at: string) =>
      store.run(
        "UPDATE code60_workstream_actions SET status = 'replaced', updated_at = ? " +
          "WHERE workstream_id = ? AND kind = ? AND target = ? AND status = 'waiting'",
        at,
        workstream,
        request.kind,
        targetOf(request),
      ),
    /** Moves an action on from `from`; false when something else already did. */
    settle: (
      id: string,
      from: WorkstreamActionStatus,
      to: WorkstreamActionStatus,
      at: string,
      detail?: string,
      decision?: DeliveryAction["decision"],
    ) =>
      store.run(
        "UPDATE code60_workstream_actions SET status = ?, detail = ?, decision = ?, " +
          "updated_at = ? WHERE id = ? AND workstream_id = ? AND status = ?",
        to,
        detail ?? null,
        decision ?? null,
        at,
        id,
        workstream,
        from,
      ) > 0,
    /** The comments Code60 sent, or may have sent, to a pull request. */
    comments: (number: number) =>
      select("kind = 'comment' AND status IN ('started', 'done', 'unknown')").flatMap(
        ({ request }) =>
          request.kind === "comment" && request.target === "pull" && request.number === number
            ? [request.body]
            : [],
      ),
    /** Undefined for a pull request an earlier Code60 saved, which told nobody anything. */
    told: ({ repository, number }: Pick<PullRecord, "repository" | "number">) => {
      const told = store.get(
        "SELECT told FROM code60_workstream_pulls " +
          "WHERE workstream_id = ? AND repository = ? AND number = ?",
        workstream,
        repository,
        number,
      )?.told;
      return typeof told === "string" ? (JSON.parse(told) as PullTold) : undefined;
    },
    tell: ({ repository, number }: Pick<PullRecord, "repository" | "number">, told: PullTold) =>
      store.run(
        "UPDATE code60_workstream_pulls SET told = ? " +
          "WHERE workstream_id = ? AND repository = ? AND number = ?",
        JSON.stringify(told),
        workstream,
        repository,
        number,
      ),
    pulls: () =>
      store
        .all(
          "SELECT * FROM code60_workstream_pulls WHERE workstream_id = ? ORDER BY number DESC",
          workstream,
        )
        .map(readPull),
    pull: (number: number) => {
      const row = store.get(
        "SELECT * FROM code60_workstream_pulls WHERE workstream_id = ? AND number = ? " +
          "ORDER BY updated_at DESC LIMIT 1",
        workstream,
        number,
      );
      return row && readPull(row);
    },
    /** Saves what was read; who opened it and when is kept from the first save. */
    savePull: (pull: PullRecord) =>
      store.run(
        "INSERT INTO code60_workstream_pulls (workstream_id, repository, number, branch, base, " +
          "title, head, state, checks, opened_outside, merged_outside, task_id, created_at, " +
          "updated_at, merged_at, told) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}') " +
          "ON CONFLICT (workstream_id, repository, number) DO UPDATE SET base = excluded.base, " +
          "title = excluded.title, head = excluded.head, state = excluded.state, " +
          "checks = excluded.checks, merged_outside = excluded.merged_outside, " +
          "opened_outside = MIN(opened_outside, excluded.opened_outside), " +
          "task_id = COALESCE(excluded.task_id, task_id), updated_at = excluded.updated_at, " +
          "merged_at = COALESCE(excluded.merged_at, merged_at)",
        workstream,
        pull.repository,
        pull.number,
        pull.branch,
        pull.base,
        pull.title,
        pull.head,
        pull.state,
        pull.checks ? JSON.stringify(pull.checks) : null,
        pull.openedOutside ? 1 : 0,
        pull.mergedOutside ? 1 : 0,
        pull.taskId ?? null,
        pull.createdAt,
        pull.updatedAt,
        pull.mergedAt ?? null,
      ),
  };
}
export type DeliveryStore = ReturnType<typeof deliveryStore>;
