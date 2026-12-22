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

/** One entry per worker, in dispatch order. */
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
