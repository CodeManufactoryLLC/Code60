import type { AgentSpec, Agents } from "../agents/index.js";
import {
  FACTORY_LIMITS,
  FACTORY_REVIEW_DIFF_LIMIT,
  FACTORY_REVIEW_PART_FILES_LIMIT,
  type FactoryReview,
  type FactoryReviewInput,
  type FactoryReviewPart,
  parseFactoryReview,
  renderFactoryReview,
} from "../contracts/index.js";
import { oneShot } from "./kernel/index.js";

/** A review reads a whole diff; it gets longer than other helpers. */
const REVIEW_TIMEOUT_MS = 600_000;
const REPLY_LIMIT = 60_000;

/** One file's section of a Git diff, from its `diff --git` line. */
interface FileSection {
  path: string;
  text: string;
}

/** The path a `diff --git a/<x> b/<y>` line names: the new one. */
function sectionPath(header: string): string {
  const line = header.split("\n", 1)[0] ?? "";
  const match = /^diff --git (?:"?a\/.*?"? )?"?b\/(.*?)"?$/.exec(line);
  return match?.[1] ?? line.replace(/^diff --git /, "");
}

/** The diff cut at each `diff --git` line; text before the first is a section of its own. */
function fileSections(diff: string): FileSection[] {
  const starts = [...diff.matchAll(/^diff --git /gm)].map((match) => match.index);
  if (starts[0] !== 0) starts.unshift(0);
  return starts.map((start, i) => {
    const text = diff.slice(start, starts[i + 1] ?? diff.length);
    return { path: text.startsWith("diff --git ") ? sectionPath(text) : "", text };
  });
}

/** Cuts `text` at line ends into pieces of at most `limit`, and a line longer than that by length. */
function byLines(text: string, limit: number): string[] {
  const pieces: string[] = [];
  let piece = "";
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (piece.length + line.length > limit && piece) {
      pieces.push(piece);
      piece = "";
    }
    if (line.length <= limit) piece += line;
    else for (let at = 0; at < line.length; at += limit) pieces.push(line.slice(at, at + limit));
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/**
 * One file's section in pieces of at most `limit`, each led by the file's header (its lines before
 * the first hunk) so a reviewer knows which file a piece is from. Cut at hunks, then at lines.
 */
function splitSection(section: FileSection, limit: number): string[] {
  if (section.text.length <= limit) return [section.text];
  const first = section.text.search(/^@@/m);
  const header = first > 0 ? section.text.slice(0, first) : "";
  const room = limit - header.length;
  // A header too long to repeat (a rename of a very long path): the section by lines alone.
  if (room < limit / 2) return byLines(section.text, limit);
  const body = section.text.slice(header.length);
  const hunks = body.split(/^(?=@@)/m);
  const pieces: string[] = [];
  let piece = "";
  for (const hunk of hunks) {
    for (const chunk of hunk.length <= room ? [hunk] : byLines(hunk, room)) {
      if (piece.length + chunk.length > room && piece) {
        pieces.push(header + piece);
        piece = "";
      }
      piece += chunk;
    }
  }
  if (piece) pieces.push(header + piece);
  return pieces;
}

/** One part of a change split for review: its diff and the files it holds. */
export interface FactoryDiffPart {
  diff: string;
  paths: string[];
}

/**
 * A diff in parts of at most `limit` characters, in order, each holding whole files where they fit
 * and never dropping a character of the change: a file too long for one part is cut at its hunks,
 * each piece led by the file's header. A diff within `limit` is one part.
 */
export function splitFactoryDiff(diff: string, limit: number): FactoryDiffPart[] {
  if (diff.length <= limit)
    return [{ diff, paths: fileSections(diff).flatMap((s) => (s.path ? [s.path] : [])) }];
  const parts: FactoryDiffPart[] = [];
  let current: FactoryDiffPart = { diff: "", paths: [] };
  const flush = () => {
    if (current.diff) parts.push(current);
    current = { diff: "", paths: [] };
  };
  for (const section of fileSections(diff)) {
    for (const piece of splitSection(section, limit)) {
      if (current.diff.length + piece.length > limit) flush();
      current.diff += piece;
      if (section.path && current.paths.at(-1) !== section.path) current.paths.push(section.path);
    }
  }
  flush();
  return parts;
}

/** One isolated reviewer turn over the prompt of a whole change or of one part of it. */
async function reviewTurn(
  agents: Agents,
  spec: AgentSpec,
  prompt: string,
  signal: AbortSignal,
  timeoutMs: number,
  onText?: (chunk: string) => void,
): Promise<FactoryReview> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("The review timed out")), timeoutMs);
  try {
    const { stopReason, text } = await oneShot(
      agents,
      { ...spec, mcpServers: [] },
      prompt,
      AbortSignal.any([signal, abort.signal]),
      {
        promptId: "utility.factory-review",
        helperKind: "factory-review",
        outputLimit: REPLY_LIMIT,
        onOverflow: () => abort.abort(new Error("The review is longer than its limit")),
        exitError: () => new Error("The reviewer's provider exited"),
        onText,
      },
    );
    if (stopReason !== "end_turn") throw new Error("The review did not finish");
    try {
      return parseFactoryReview(text);
    } catch {
      throw new Error("The reviewer's answer could not be read");
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The verdicts of every part as one: approved only when every part approved; otherwise each
 * part's findings, in order, within the limits of one review.
 */
function combineFactoryReviews(reviews: readonly FactoryReview[]): FactoryReview {
  if (reviews.length === 1 && reviews[0]) return reviews[0];
  const count = reviews.length;
  const changes = reviews.flatMap((review, i) => (review.decision === "changes" ? [i + 1] : []));
  const findings = reviews.flatMap((review) => review.findings);
  const kept = findings.slice(0, FACTORY_LIMITS.findings);
  const left = findings.length - kept.length;
  const summary = changes.length
    ? `The change was reviewed in ${count} parts; ${changes.length === 1 ? `part ${changes[0]} asked` : `parts ${changes.join(", ")} asked`} for changes.${left ? ` ${left} more findings were left out of this list.` : ""} ${reviews
        .filter((review) => review.decision === "changes")
        .map((review) => review.summary)
        .join(" ")}`
    : `The change was reviewed in ${count} parts, and every part was approved. ${reviews.map((review) => review.summary).join(" ")}`;
  return {
    decision: changes.length ? "changes" : "approve",
    summary: summary.trim().slice(0, FACTORY_LIMITS.reviewSummary),
    findings: kept,
  };
}

/**
 * The review of a Factory change: isolated turns with no tools, no permissions and no project
 * directory, whose only output is a verdict. A change longer than one turn can read is reviewed
 * in parts, one turn each, in order; it is approved only when every part is (SEC-2.4.4). A reply
 * Code60 cannot read is an error, never an approval. `onText` sees the replies as they stream,
 * for a person to watch; it is display only and never decides the verdict.
 */
export async function reviewFactoryChange(
  agents: Agents,
  spec: AgentSpec,
  input: FactoryReviewInput,
  signal: AbortSignal,
  timeoutMs: number = REVIEW_TIMEOUT_MS,
  onText?: (chunk: string) => void,
): Promise<FactoryReview> {
  if (input.diff.length <= FACTORY_REVIEW_DIFF_LIMIT)
    return reviewTurn(agents, spec, renderFactoryReview(input), signal, timeoutMs, onText);
  const parts = splitFactoryDiff(
    input.diff,
    FACTORY_REVIEW_DIFF_LIMIT - FACTORY_REVIEW_PART_FILES_LIMIT,
  );
  const reviews: FactoryReview[] = [];
  for (const [i, { diff, paths }] of parts.entries()) {
    signal.throwIfAborted();
    const own = new Set(paths);
    const part: FactoryReviewPart = {
      index: i + 1,
      count: parts.length,
      others: [...new Set(parts.flatMap((other) => other.paths))].filter((path) => !own.has(path)),
    };
    onText?.(`${i ? "\n\n" : ""}Part ${part.index} of ${part.count}\n`);
    try {
      reviews.push(
        await reviewTurn(
          agents,
          spec,
          renderFactoryReview({ ...input, diff }, part),
          signal,
          timeoutMs,
          onText,
        ),
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Part ${part.index} of ${part.count}: ${reason}`, { cause: error });
    }
  }
  return combineFactoryReviews(reviews);
}
