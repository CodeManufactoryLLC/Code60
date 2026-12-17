import { join } from "node:path";
import { type HelperTurn, helperTurnSchema } from "../contracts/index.js";
import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "../platform/index.js";
import type { HelperLedger } from "./kernel/index.js";
import { createRecordStore, type RecordFs } from "./records.js";

const LEDGER_FILE = /^turns-\d{4}-\d{2}\.jsonl$/;

/** A helper ledger that can also be read back, newest turn first. */
export interface StoredHelperLedger extends HelperLedger {
  readBlob(sha256: string): Promise<string | undefined>;
  /**
   * The `limit` turns written last, latest first. A turn is written when its texts are kept, so
   * two turns that ended together may be in either order. A line that cannot be read is skipped.
   */
  recent(limit: number): Promise<HelperTurn[]>;
}

/**
 * Where one-turn helpers (a title, an overview, a review, a draft, a memory extraction) record
 * what they sent. Helpers have no run and no project, so their turns go to one ledger in the
 * application's state: a file a month of envelopes, with the delivered texts beside them by hash.
 * It is transcript data and has the retention of run records (SEC-3.1.2).
 */
export function createHelperLedger(fs: RecordFs, directory: string): StoredHelperLedger {
  const blobs = createRecordStore(fs, directory);
  let writes: Promise<void> = Promise.resolve();
  return {
    putBlob: (text) => blobs.putBlob(text),
    readBlob: (sha256) => blobs.readBlob(sha256),
    appendHelperTurn(turn) {
      const file = join(directory, `turns-${turn.at.slice(0, 7)}.jsonl`);
      const next = writes.then(async () => {
        await fs.mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
        await fs.appendFile(file, `${JSON.stringify(turn)}\n`, { mode: PRIVATE_FILE_MODE });
      });
      // One failed write does not stop the turns after it.
      writes = next.catch(() => {});
      return next;
    },
    async recent(limit) {
      await writes;
      const names = (await fs.readdir(directory).catch(() => [] as string[]))
        .filter((name) => LEDGER_FILE.test(name))
        .sort()
        .reverse();
      const turns: HelperTurn[] = [];
      for (const name of names) {
        if (turns.length >= limit) break;
        const lines = (await fs.readFile(join(directory, name), "utf8")).split("\n").reverse();
        for (const line of lines) {
          if (turns.length >= limit) break;
          if (line === "") continue;
          try {
            const turn = helperTurnSchema.safeParse(JSON.parse(line));
            if (turn.success) turns.push(turn.data);
          } catch {
            // A line cut short by a crash is skipped; the turns around it still read.
          }
        }
      }
      return turns;
    },
  };
}
