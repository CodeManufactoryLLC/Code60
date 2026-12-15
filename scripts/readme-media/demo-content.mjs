// Fictional demo content for README screenshots: the project files, the Relay request and
// what each worker does. Names are invented; keep them free of real people, companies and
// paths.

export const DEMO_PROJECT = "orchard-api";

export const DEMO_REQUEST =
  "Add rate limiting to the public API: 100 requests per minute per key, with tests and a note in the API guide.";

export const PROJECT_FILES = {
  "package.json": `${JSON.stringify(
    {
      name: "orchard-api",
      version: "0.4.0",
      private: true,
      type: "module",
      scripts: { start: "node src/server.js", test: "node --test" },
    },
    null,
    2,
  )}\n`,
  "src/server.js": `import { createServer } from "node:http";
import { routes } from "./routes.js";

export function createApp() {
  return createServer(async (request, response) => {
    const route = routes.find((candidate) => candidate.matches(request));
    if (!route) {
      response.writeHead(404).end();
      return;
    }
    await route.handle(request, response);
  });
}

if (import.meta.url === \`file://\${process.argv[1]}\`) createApp().listen(8080);
`,
  "src/routes.js": `const json = (response, status, body) =>
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

export const routes = [
  {
    matches: (request) => request.method === "GET" && request.url === "/v1/harvests",
    handle: (_request, response) => json(response, 200, { harvests: [] }),
  },
  {
    matches: (request) => request.method === "GET" && request.url === "/v1/health",
    handle: (_request, response) => json(response, 200, { ok: true }),
  },
];
`,
  "test/routes.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { routes } from "../src/routes.js";

test("lists harvests", () => {
  assert.ok(routes.some((route) => route.matches({ method: "GET", url: "/v1/harvests" })));
});
`,
  "docs/api.md": `# Orchard API Guide

All endpoints live under \`/v1\` and return JSON.

## Authentication

Send your key in the \`x-api-key\` header.

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| GET | /v1/harvests | List recorded harvests |
| GET | /v1/health | Service health |
`,
  "README.md": "# orchard-api\n\nA small HTTP service for orchard harvest records.\n",
};

const LIMITER = `const WINDOW_MS = 60_000;
const LIMIT = 100;

/** Allows LIMIT requests per key in each rolling minute, using a token bucket per key. */
export function rateLimit({ limit = LIMIT, windowMs = WINDOW_MS, now = Date.now } = {}) {
  const buckets = new Map();
  return (request, response) => {
    const key = request.headers["x-api-key"] ?? "anonymous";
    const time = now();
    const bucket = buckets.get(key) ?? { tokens: limit, updated: time };
    const refill = ((time - bucket.updated) / windowMs) * limit;
    bucket.tokens = Math.min(limit, bucket.tokens + refill);
    bucket.updated = time;
    buckets.set(key, bucket);
    response.setHeader("x-ratelimit-limit", String(limit));
    if (bucket.tokens < 1) {
      const retry = Math.ceil(((1 - bucket.tokens) / limit) * windowMs / 1000);
      response.writeHead(429, { "retry-after": String(retry) }).end();
      return false;
    }
    bucket.tokens -= 1;
    response.setHeader("x-ratelimit-remaining", String(Math.floor(bucket.tokens)));
    return true;
  };
}
`;

const LIMITER_TEST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { rateLimit } from "../src/rate-limit.js";

const fakeResponse = () => {
  const headers = {};
  return {
    headers,
    status: 200,
    setHeader: (name, value) => (headers[name] = value),
    writeHead(status, extra = {}) {
      this.status = status;
      Object.assign(headers, extra);
      return { end() {} };
    },
  };
};

test("allows the first 100 requests in a minute", () => {
  const limiter = rateLimit({ now: () => 0 });
  for (let index = 0; index < 100; index++)
    assert.equal(limiter({ headers: { "x-api-key": "k" } }, fakeResponse()), true);
});

test("answers 429 with retry-after once the bucket is empty", () => {
  const limiter = rateLimit({ limit: 1, now: () => 0 });
  limiter({ headers: { "x-api-key": "k" } }, fakeResponse());
  const response = fakeResponse();
  assert.equal(limiter({ headers: { "x-api-key": "k" } }, response), false);
  assert.equal(response.status, 429);
  assert.equal(response.headers["retry-after"], "60");
});

test("keeps separate buckets per key", () => {
  const limiter = rateLimit({ limit: 1, now: () => 0 });
  assert.equal(limiter({ headers: { "x-api-key": "a" } }, fakeResponse()), true);
  assert.equal(limiter({ headers: { "x-api-key": "b" } }, fakeResponse()), true);
});
`;

const SERVER_WITH_LIMIT = PROJECT_FILES["src/server.js"]
  .replace(
    'import { routes } from "./routes.js";',
    'import { rateLimit } from "./rate-limit.js";\nimport { routes } from "./routes.js";\n\nconst limit = rateLimit();',
  )
  .replace(
    "    const route = routes.find",
    "    if (!limit(request, response)) return;\n    const route = routes.find",
  );

const GUIDE_NOTE = `
## Rate limits

Each API key may make **100 requests per minute**. Every response carries
\`x-ratelimit-limit\` and \`x-ratelimit-remaining\`. Past the limit the API answers
\`429 Too Many Requests\` with a \`retry-after\` header in seconds.
`;

/** One entry per plan task, in plan order. */
export const WORKER_SCRIPTS = [
  {
    task: "Add a per-key token-bucket limiter and apply it to every route",
    label: "Rate limiter",
    checked: "the limiter runs before routing and existing tests pass.",
    steps: [
      { thought: "Find where requests enter the app before adding middleware." },
      {
        // One Code Mode script runs several codebase tools; only its result reaches the model.
        script: {
          id: "r0",
          title: "Find the request entry points",
          code: [
            'const entry = await tools.code60_code__code60_search_codebase({ query: "createServer request handler" });',
            'const routing = await tools.code60_code__code60_search_codebase({ query: "route matches request" });',
            "const index = await tools.code60_code__code60_codebase_index_status({});",
            "return { files: [...new Set([...(entry.hits ?? []), ...(routing.hits ?? [])].map((hit) => hit.path))], index };",
          ].join("\n"),
          ms: 900,
        },
      },
      {
        tool: {
          id: "r1",
          title: "Read src/server.js",
          kind: "read",
          locations: ["src/server.js"],
          ms: 700,
        },
      },
      {
        tool: {
          id: "r2",
          title: "Read src/routes.js",
          kind: "read",
          locations: ["src/routes.js"],
          ms: 500,
        },
      },
      {
        tool: {
          id: "r3",
          title: "Create src/rate-limit.js",
          kind: "edit",
          locations: ["src/rate-limit.js"],
          ms: 1200,
        },
      },
      { write: { path: "src/rate-limit.js", content: LIMITER } },
      {
        tool: {
          id: "r4",
          title: "Edit src/server.js",
          kind: "edit",
          locations: ["src/server.js"],
          ms: 900,
        },
      },
      { write: { path: "src/server.js", content: SERVER_WITH_LIMIT } },
      { tool: { id: "r5", title: "Run npm test", kind: "execute", ms: 1400 } },
      {
        message:
          "Added a token-bucket limiter (100 requests per minute per key) and applied it before routing. Existing tests pass.",
      },
    ],
  },
  {
    task: "Cover the limiter with unit tests, including the 429 path",
    label: "Limiter tests",
    checked: "three new tests cover the allowance, the 429 path and per-key buckets.",
    steps: [
      { thought: "Test the limiter through its public function with a fixed clock." },
      {
        tool: {
          id: "t1",
          title: "Read test/routes.test.js",
          kind: "read",
          locations: ["test/routes.test.js"],
          ms: 600,
        },
      },
      {
        tool: {
          id: "t2",
          title: "Create test/rate-limit.test.js",
          kind: "edit",
          locations: ["test/rate-limit.test.js"],
          ms: 1500,
        },
      },
      { write: { path: "test/rate-limit.test.js", content: LIMITER_TEST } },
      { tool: { id: "t3", title: "Run node --test", kind: "execute", ms: 1600 } },
      {
        message:
          "Three tests cover the allowance, the 429 response with retry-after, and separate buckets per key. All pass.",
      },
    ],
  },
  {
    task: "Document the limit and its headers in the API guide",
    label: "API guide",
    checked: "the guide documents the limit and its headers.",
    steps: [
      {
        tool: {
          id: "d1",
          title: "Read docs/api.md",
          kind: "read",
          locations: ["docs/api.md"],
          ms: 800,
        },
      },
      {
        tool: {
          id: "d2",
          title: "Edit docs/api.md",
          kind: "edit",
          locations: ["docs/api.md"],
          ms: 1100,
        },
      },
      { append: { path: "docs/api.md", content: GUIDE_NOTE } },
      {
        message:
          "Added a Rate limits section describing the allowance, headers and the 429 response.",
      },
    ],
  },
];

/** Two more small repositories, so the Codebase Index lists several. */
export const EXTRA_REPOSITORIES = {
  "orchard-web": {
    "package.json": `${JSON.stringify({ name: "orchard-web", version: "1.2.0", private: true, type: "module" }, null, 2)}\n`,
    "src/api-client.js": `const BASE = "/api";

/** Fetches harvest records for one orchard, page by page. */
export async function listHarvests(orchardId, { page = 1, key } = {}) {
  const response = await fetch(\`\${BASE}/orchards/\${orchardId}/harvests?page=\${page}\`, {
    headers: { "x-api-key": key },
  });
  if (response.status === 429) throw new Error("Rate limited: try again in a minute");
  if (!response.ok) throw new Error(\`Request failed: \${response.status}\`);
  return response.json();
}
`,
    "src/harvest-table.js": `import { listHarvests } from "./api-client.js";

/** Renders a harvest table row for each record. */
export async function renderHarvestTable(element, orchardId, key) {
  const { records } = await listHarvests(orchardId, { key });
  element.replaceChildren(
    ...records.map((record) => {
      const row = document.createElement("tr");
      row.append(cell(record.variety), cell(\`\${record.weightKg} kg\`), cell(record.pickedOn));
      return row;
    }),
  );
}

const cell = (text) => Object.assign(document.createElement("td"), { textContent: text });
`,
  },
  "orchard-billing": {
    "package.json": `${JSON.stringify({ name: "orchard-billing", version: "0.9.1", private: true, type: "module" }, null, 2)}\n`,
    "src/invoices.js": `/** Builds a monthly invoice from metered API requests per key. */
export function invoiceFor(key, requests, { pricePerThousand = 0.4 } = {}) {
  const billable = Math.max(0, requests - 10_000);
  return { key, requests, amount: Math.round((billable / 1000) * pricePerThousand * 100) / 100 };
}
`,
    "src/meter.js": `/** Counts API requests per key for billing, reset at the start of each month. */
export function createMeter() {
  const counts = new Map();
  return {
    record(key) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
    total(key) {
      return counts.get(key) ?? 0;
    },
    reset() {
      counts.clear();
    },
  };
}
`,
  },
};

/** What the Search scene asks of each repository. */
export const SEARCH_QUERY = "count requests per API key";

/** The spec the Specs scene writes, one step per turn of the spec assistant. */
export const SPEC_IDEA =
  "Let API customers export their harvest records as CSV, filtered by orchard and date range.";
export const SPEC = {
  title: "CSV export for harvest records",
  intent:
    "API customers want their harvest records in spreadsheets. Add a CSV export for one orchard's harvests, filtered by date range, that streams large results and respects the rate limit.",
  requirements: [
    {
      id: "REQ-1",
      title: "Export endpoint",
      section: "API",
      text: "When a client requests /orchards/{id}/harvests.csv, the API shall respond with text/csv and one row per harvest record.",
    },
    {
      id: "REQ-2",
      title: "Date filter",
      section: "API",
      text: "When the request has from and to dates, the API shall include only records picked within that range.",
    },
    {
      id: "REQ-3",
      title: "Streaming",
      section: "Performance",
      text: "While an export holds more than 1,000 rows, the API shall stream rows instead of buffering the whole file.",
    },
    {
      id: "REQ-4",
      title: "Rate limit",
      section: "API",
      text: "If the client's key has used its allowance, then the API shall respond 429 before reading any records.",
    },
  ],
  design: {
    summary:
      "A new route streams rows from the records store through a small CSV encoder, behind the existing rate limiter.",
    sections: [
      {
        title: "Route and filter",
        requirementIds: ["REQ-1", "REQ-2"],
        body: "Add GET /orchards/:id/harvests.csv to routes.js. Parse from and to as ISO dates and pass them to the store query.",
      },
      {
        title: "Streaming encoder",
        requirementIds: ["REQ-3"],
        body: "src/csv.js turns an async iterator of records into CSV lines, quoting fields that hold commas or quotes.",
      },
      {
        title: "Limits",
        requirementIds: ["REQ-4"],
        body: "The route sits after the rate limiter, so a 429 is sent before the store is touched.",
      },
    ],
  },
  plan: {
    stages: [
      {
        name: "Build",
        tasks: [
          {
            id: "T1",
            title: "CSV encoder with quoting",
            lane: "Lane A",
            requirementIds: ["REQ-3"],
            needs: [],
            details: "Write src/csv.js and its unit tests.",
          },
          {
            id: "T2",
            title: "Export route and date filter",
            lane: "Lane B",
            requirementIds: ["REQ-1", "REQ-2", "REQ-4"],
            needs: [],
            details: "Add the route behind the limiter and parse the date range.",
          },
        ],
      },
      {
        name: "Prove",
        tasks: [
          {
            id: "T3",
            title: "End-to-end export test",
            lane: "Lane A",
            requirementIds: ["REQ-1", "REQ-2", "REQ-3", "REQ-4"],
            needs: ["T1", "T2"],
            details: "Request a 5,000-row export and check rows, filter and the 429 path.",
          },
        ],
      },
    ],
  },
};

/** The workflow the long-horizon scene runs: two lanes, then a stage that depends on both. */
export const WORKFLOW_REQUEST =
  "Harden the public API: validate request bodies, add request IDs to every response, then document the error codes.";
export const WORKFLOW_DRAFT = {
  name: "Harden the public API",
  tasks: [
    {
      id: "T1",
      stage: 1,
      lane: "Lane A",
      needs: [],
      name: "Validate request bodies",
      instructions: "Reject malformed JSON bodies with 400 and a clear error.",
      verify: "Send empty, malformed and valid bodies to every POST route.",
      checks: ["node --test"],
    },
    {
      id: "T2",
      stage: 1,
      lane: "Lane B",
      needs: [],
      name: "Add request IDs",
      instructions: "Give every response an x-request-id header and log it.",
      verify: "Every response carries a unique x-request-id.",
      checks: ["node --test"],
    },
    {
      id: "T3",
      stage: 2,
      lane: "Lane A",
      needs: ["T1", "T2"],
      name: "Document error codes",
      instructions: "List every error status and body in docs/api.md.",
      verify: "Each documented status matches the code.",
      checks: [],
    },
  ],
};
/** The verifier's first verdict on T1, so the run shows a repair. */
export const WORKFLOW_REJECTION = "An empty body returns 500, not 400. Add the empty-body case.";

/** Cards for the Factory board: column id, name, description and tags. */
export const FACTORY_TASKS = [
  [
    "done",
    "Request IDs in every response",
    "Merged after review and green checks.",
    ["PR #124", "Merged"],
  ],
  [
    "factory-deploying",
    "Webhooks for new harvests",
    "Merged; following the deploy checks.",
    ["PR #126"],
  ],
  [
    "factory-review",
    "Validate request bodies",
    "Reviewer approved; checks running.",
    ["PR #128", "Approved"],
  ],
  ["factory-building", "Per-key rate limits", "Stage 2 of 2: tests and API guide.", ["Building"]],
  [
    "factory-queued",
    "Paginate the orchards list",
    "Spec approved. Next in line.",
    ["Spec approved"],
  ],
  ["factory-queued", "Retry failed uploads", "Spec approved.", ["Spec approved"]],
  ["factory-spec", "CSV export for harvest records", "Spec: plan waiting for approval.", ["Spec"]],
];
