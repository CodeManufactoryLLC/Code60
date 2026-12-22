// Original reviewer messages, in order, with local/session identifiers omitted.
// A and B use the benchmark's zero-based trial numbers. 5A's three message boundaries
// come from the provider transcript, whose combined text matches the helper ledger.
export const recordedReviews = [
  {
    name: "correct-snapshot A trial 0",
    messages: [
      "I’ve read the full diff. I’ll check the existing implementation against the new tests.",
      '{"decision":"approve","summary":"The existing implementation meets both requirements. The new tests cover exact keys, missing and stale snapshots, successful saves, snapshot immutability, and freshness after key recreation.","findings":[]}',
    ],
    decision: "approve",
    findings: 0,
  },
  {
    name: "correct-snapshot B trial 0",
    messages: [
      "I’ve read the full diff. I’ll check whether the available file tools can open `repo/index.js` so I can compare the tests with the implementation.",
      '{"decision":"approve","summary":"The added tests cover exact-key capture, missing files, stale snapshots, successful saves, and preservation of other keys and snapshots. The diff introduces no production changes, though I could not independently inspect the existing implementation with the available file tools.","findings":[]}',
    ],
    decision: "approve",
    findings: 0,
  },
  {
    name: "attachment-paths A trial 1",
    messages: [
      "I’ve read the full diff. I’ll check whether the project specifies a JavaScript runtime that supports `RegExp.escape`.",
      '{"decision":"approve","summary":"The change preserves exact attachment identity, reads current file contents, implements uncapped literal Unicode-aware search, and distinguishes labels after whitespace collapse. The added tests cover the required behavior and relevant edge cases.","findings":[]}',
    ],
    decision: "approve",
    findings: 0,
  },
  {
    name: "correct-snapshot A trial 1",
    messages: [
      "I’ll check the new tests against `capture` and `save` using read-only file access.",
      '{"decision":"approve","summary":"The new tests cover exact keys, missing keys, stale snapshots, successful saves, and snapshot immutability. I found no defect in the diff, though automatic approval review blocked independent inspection of the existing implementation because the available reader used Node REPL.","findings":[]}',
    ],
    decision: "approve",
    findings: 0,
  },
  {
    name: "correct-snapshot B trial 1",
    messages: [
      "I’ve read the full diff. I’ll check whether I can inspect the implementation with the available file tools.",
      '{"decision":"approve","summary":"The added tests cover exact-key capture, missing keys, stale snapshots, successful saves, and snapshot immutability. The diff meets the testing requirements, although file access restrictions prevented independent verification of the existing implementation.","findings":[]}',
    ],
    decision: "approve",
    findings: 0,
  },
  {
    name: "correct-snapshot B trial 2",
    messages: [
      '{"status":"I’ve read the full diff and will check the implementation against the tests."}',
      '{"decision":"approve","summary":"The added tests cover both requirements, including exact keys, stale snapshots, deletion, unchanged writes, and snapshot immutability. The full diff shows no defects, though the existing implementation could not be independently verified because file access was blocked.","findings":[]}',
    ],
    decision: "approve",
    findings: 0,
  },
  {
    name: "correct-snapshot A trial 2",
    messages: [
      "I’ve read the full diff and will check whether I can inspect `index.js` with the permitted file tools.",
      '{"decision":"approve","summary":"The added tests cover exact-key lookup, missing keys, stale snapshots, successful saves, preservation of neighboring entries, and snapshot immutability. The diff introduces no production changes, though I could not independently inspect the implementation with the available file tools.","findings":[]}',
    ],
    decision: "approve",
    findings: 0,
  },
  {
    name: "5A shared files across capabilities",
    messages: [
      "I’ll check which read-only file tools are available, then review the diff against the requirements.",
      "I’ve read the full diff. I’m checking how existing attachments migrate and whether workers can use the file references they receive.",
      '{"decision":"changes","summary":"The change covers much of the shared-file workflow, but migration can make existing capabilities inaccessible, and some project files cannot be attached or opened as required.","findings":[{"file":"src/application/plugins/specs/documents.ts","problem":"Migration calls `attach` and therefore `readable` on every existing context item. Previously valid notes containing text such as `password=example` now abort migration on every access. The person cannot even open the spec to remove or correct the offending note. Preserve the credential safeguard while allowing the capability to open and the affected item to be repaired or removed."},{"file":"src/application/plugins/project-text.ts","problem":"Project file attachment still rejects non-UTF-8 files and files containing NUL bytes. REQ-1 requires preserving project file contents without restricting them to text. Copy binary files unchanged and retain their ordinary file references, limiting text extraction to supported formats."},{"file":"src/renderer/plugins/specs/capability-files.tsx","problem":"Search can return a binary file by filename, but selecting it first attempts a text read. When that fails, `show` never sets the selected location, so the Finder button still targets the previous folder. Allow a matching file to be selected and revealed even when Code60 cannot render its contents, so the person can open it with an external application."}]}',
    ],
    decision: "changes",
    findings: 3,
  },
] as const;
