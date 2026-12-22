import type { GithubPullRemark } from "../../../bridge/index.js";
import type { PullRecord } from "./delivery-store.js";

/** What a Work Owner has been told of one pull request. Empty for one it was told nothing of. */
export interface PullTold {
  state?: PullRecord["state"] | undefined;
  /** The commit whose failed checks it knows of. */
  failed?: string | undefined;
  /** The commit whose checks it knows passed. */
  passed?: string | undefined;
  /** The commit and number of checks that had all passed at the last look. */
  passing?: string | undefined;
  /** The time of the newest remark it knows of, and the ids of those near that time. */
  at?: string | undefined;
  ids?: string[] | undefined;
}

/** GitHub can show a remark a little after a later one, so this much is compared by id. */
const LATE_MS = 10 * 60_000;
/** Remarks one update carries; the rest are counted, and the Work Owner can read them. */
const REMARKS = 20;
/** Characters one update's remarks take together, within what one message holds. */
const TEXT = 20_000;

const plain = (text: string) => text.replace(/\r\n/g, "\n").trim();

/** Remarks not told of yet. `sent` holds the comments Code60 posted for the workstream. */
function freshRemarks(told: PullTold, remarks: readonly GithubPullRemark[], sent: Set<string>) {
  const floor = told.at === undefined ? Number.NEGATIVE_INFINITY : Date.parse(told.at) - LATE_MS;
  const known = new Set(told.ids);
  const recent = remarks.filter(({ at }) => Date.parse(at) >= floor);
  const fresh = recent.filter(
    ({ id, own, kind, text }) =>
      !known.has(id) && !(own && kind === "comment" && sent.has(plain(text))),
  );
  const at = remarks.at(-1)?.at ?? told.at;
  const from = at === undefined ? 0 : Date.parse(at) - LATE_MS;
  const ids = remarks.filter((remark) => Date.parse(remark.at) >= from).map(({ id }) => id);
  return { fresh, at, ids };
}

/** The latest remarks that fit, oldest first. */
function fitting(fresh: readonly GithubPullRemark[]) {
  const shown: object[] = [];
  let left = TEXT;
  for (const { id: _id, own: _own, kind, lines, ...remark } of fresh.toReversed()) {
    const entry = { event: kind, ...remark, ...(lines?.length ? { lines } : {}) };
    left -= JSON.stringify(entry).length;
    if (shown.length >= REMARKS || (left < 0 && shown.length > 0)) break;
    shown.unshift(left < 0 ? { event: kind, ...remark, text: "Too long. Read it at url." } : entry);
  }
  return shown;
}

/**
 * What happened on a pull request that its Work Owner has not been told, and what it knows after
 * that (REQ-7.1). `remarks` is undefined when they could not be read: they are told of later.
 */
export function pullNews(
  told: PullTold,
  pull: Pick<PullRecord, "state" | "head" | "checks">,
  remarks: readonly GithubPullRemark[] | undefined,
  comments: readonly string[],
): { events: object[]; told: PullTold } {
  const events: object[] = [];
  const next: PullTold = { ...told, state: pull.state };
  const { state, head, checks } = pull;
  const finished = state === "merged" || state === "closed";
  if (finished && told.state !== state) events.push({ event: state });
  else if (state === "open" && told.state === "queued") events.push({ event: "left_merge_queue" });
  const passing = checks?.state === "success" && checks.total > 0;
  // Quick checks can pass before GitHub lists the others, so two looks have to agree.
  const seen = passing && state === "open" ? `${head} ${checks.total}` : undefined;
  if (seen && told.passing === seen && told.passed !== head) {
    events.push({ event: "checks_passed", commit: head, total: checks?.total });
    next.passed = head;
  }
  next.passing = seen;
  // Checks that run again are told of again when they fail again, and then when they pass.
  if (checks?.state !== "failure") next.failed = undefined;
  else next.passed = undefined;
  if (checks?.state === "failure" && !finished && told.failed !== head) {
    const { failed, pending, total } = checks;
    events.push({ event: "checks_failed", commit: head, failed, pending, total });
    next.failed = head;
  }
  if (remarks) {
    const { fresh, at, ids } = freshRemarks(told, remarks, new Set(comments.map(plain)));
    const shown = fitting(fresh);
    events.push(...shown);
    if (shown.length < fresh.length)
      events.push({ event: "earlier_remarks", count: fresh.length - shown.length });
    Object.assign(next, { at, ids });
  }
  return { events, told: next };
}
