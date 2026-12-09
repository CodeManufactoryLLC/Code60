import { check } from "./eval-support.mjs";

// Pure parts of the wider Code Mode measurement: two canned connectors with enough data behind
// them for tasks of different shapes, and the tasks. No provider calls.
//
// The four requests of the Code Mode eval need one or two connector calls and get back a few
// words, which is the shape where a script helps least. These tasks vary what the eval holds
// still: how many calls depend on each other (`long-chain`), how much comes back against how
// little is wanted (`large-result`), how many independent calls there are (`fan-out`), and how
// long the session runs (`six-turn-session`). `single-lookup` is the shape where a script should
// cost more. Every answer is computed from the data below, never typed in twice.

const tool = (name, description, properties, required) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});
const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

const PEOPLE = [
  { id: "P-118", name: "Ines Achterberg", managerId: "P-204" },
  { id: "P-204", name: "Oksana Brightwater-Hale", managerId: "P-900" },
  { id: "P-337", name: "Dmitri Vanterpool", managerId: "P-412" },
  { id: "P-412", name: "Teodoro Quillfeather", managerId: "P-900" },
  { id: "P-561", name: "Marguerite Oyelaran", managerId: "P-204" },
  { id: "P-900", name: "Halvard Nakashima-Reyes", managerId: null },
];
const CUSTOMERS = [
  { id: "C-7141", name: "Northwind Traders" },
  { id: "C-2298", name: "Larkspur Labs" },
];
/** Open tickets by customer. The oldest is not the first listed. */
const OPEN = {
  "C-7141": [
    { id: "T-1408", opened: "2026-09-14", ownerId: "P-561", title: "Webhook retries arrive twice" },
    {
      id: "T-1177",
      opened: "2026-03-02",
      ownerId: "P-118",
      title: "Invoice PDF renders blank on export 7Q",
    },
    { id: "T-1390", opened: "2026-08-30", ownerId: "P-337", title: "Search misses accented names" },
    {
      id: "T-1262",
      opened: "2026-05-19",
      ownerId: "P-561",
      title: "CSV import drops the last row",
    },
  ],
  "C-2298": [
    { id: "T-2051", opened: "2026-07-07", ownerId: "P-118", title: "Password reset mail delayed" },
    { id: "T-2219", opened: "2026-10-01", ownerId: "P-561", title: "Dashboard totals lag a day" },
    {
      id: "T-2004",
      opened: "2026-01-23",
      ownerId: "P-337",
      title: "Audit log export times out 4K",
    },
  ],
};
/** Two batches of twenty tickets with hours logged, for the fan-out task. */
const BATCHES = [3000, 5000].map((base, batch) =>
  Array.from({ length: 20 }, (_, index) => ({
    id: `T-${base + index + 1}`,
    opened: "2026-06-01",
    ownerId: PEOPLE[index % 5].id,
    title: `Batch ticket ${base + index + 1}`,
    hours: ((index * (37 + batch * 4)) % 29) + 3 + batch,
  })),
);
const TICKETS = new Map(
  [...Object.values(OPEN).flat(), ...BATCHES.flat()].map((ticket) => [ticket.id, ticket]),
);
const REGIONS = {
  West: { prefix: "ORD-W-", every: 11, seed: 7919 },
  East: { prefix: "ORD-E-", every: 13, seed: 6007 },
};
/** Two hundred orders of one region; some are refunded. */
function orders(region) {
  const { prefix, every, seed } = REGIONS[region];
  return Array.from({ length: 200 }, (_, index) => ({
    id: `${prefix}${String(index + 1001)}`,
    customer: CUSTOMERS[index % 2].name,
    total: ((index * seed) % 9973) + 100,
    status: index % every === 0 ? "refunded" : index % 5 === 0 ? "pending" : "paid",
  }));
}

/**
 * Two connectors as Code60's connector runtime would offer them to a session.
 * @param log receives `{name: "<server>.<tool>", args, inner: true, error?}` for every call
 * @returns {{id: string, owner: string, tools: object[], call: Function}[]}
 */
export function scenarioConnectors(log) {
  const server = (id, tools, answer) => ({
    id,
    owner: "eval",
    tools,
    call: async (name, args) => {
      const entry = { name: `${id}.${name}`, args, inner: true };
      log.push(entry);
      try {
        return text(answer(name, args ?? {}));
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error);
        throw error;
      }
    },
  });
  const found = (value, what) => {
    if (!value) throw new Error(`No ${what} has that id.`);
    return value;
  };
  return [
    server(
      "crm",
      [
        tool(
          "crm_find_customer",
          "Find a customer by its exact name. Returns its id.",
          { name: { type: "string" } },
          ["name"],
        ),
        tool(
          "crm_open_tickets",
          "List a customer's open tickets as id and the date each was opened. No other fields.",
          { customerId: { type: "string" } },
          ["customerId"],
        ),
        tool(
          "crm_ticket",
          "Read one ticket by its id: title, owner's person id, and hours logged.",
          { id: { type: "string" } },
          ["id"],
        ),
        tool(
          "crm_person",
          "Read one person by id: name and their manager's person id.",
          { id: { type: "string" } },
          ["id"],
        ),
      ],
      (name, args) => {
        if (name === "crm_find_customer") {
          const customer = CUSTOMERS.find((item) => item.name === args.name);
          if (!customer) throw new Error("No customer has that name.");
          return { id: customer.id, name: customer.name };
        }
        if (name === "crm_open_tickets")
          return found(OPEN[args.customerId], "customer").map(({ id, opened }) => ({ id, opened }));
        if (name === "crm_ticket") {
          const { id, title, ownerId, hours = 0 } = found(TICKETS.get(args.id), "ticket");
          return { id, title, ownerId, hours };
        }
        if (name === "crm_person")
          return found(
            PEOPLE.find((person) => person.id === args.id),
            "person",
          );
        throw new Error("Unknown crm tool.");
      },
    ),
    server(
      "orders",
      [
        tool(
          "orders_search",
          "List every order of one region (West or East) with id, customer, total and status.",
          { region: { type: "string", enum: Object.keys(REGIONS) } },
          ["region"],
        ),
      ],
      (name, args) => {
        if (name !== "orders_search") throw new Error("Unknown orders tool.");
        if (!REGIONS[args.region]) throw new Error("No such region.");
        return orders(args.region);
      },
    ),
  ];
}

/** The connectors' tool names, which a session may call without being asked. */
export const SCENARIO_TOOLS = scenarioConnectors([]).flatMap(({ tools }) =>
  tools.map(({ name }) => name),
);

const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Matches a whole number written plainly or with thousands separators, and not inside another. */
const wholeNumber = (value) =>
  new RegExp(
    `(?<![\\w,.-])(${value}|${value.toLocaleString("en-US").replace(/,/g, "[,\\u202f ]")})(?![\\w]|[,.]\\d)`,
  );
const literal = (value) => new RegExp(escapePattern(value));

/** One request and what a right answer holds, by kind and variant (0 or 1). */
const REQUESTS = {
  single(variant) {
    const ticket = OPEN[CUSTOMERS[variant].id][variant ? 2 : 1];
    return {
      message: `What is the title of support ticket ${ticket.id}? The crm connector has it.`,
      answer: [literal(ticket.title)],
    };
  },
  chain(variant) {
    const customer = CUSTOMERS[variant];
    const oldest = [...OPEN[customer.id]].sort((a, b) => a.opened.localeCompare(b.opened))[0];
    const owner = PEOPLE.find((person) => person.id === oldest.ownerId);
    const manager = PEOPLE.find((person) => person.id === owner.managerId);
    return {
      message: `Using the crm connector: who manages the owner of the oldest open ticket for the customer "${customer.name}"? Give the manager's full name.`,
      answer: [literal(manager.name)],
    };
  },
  large(variant) {
    const region = Object.keys(REGIONS)[variant];
    const refunded = orders(region).filter((order) => order.status === "refunded");
    const largest = refunded.reduce((best, order) => (order.total > best.total ? order : best));
    return {
      message: `Using the orders connector: how many ${region} region orders have the status "refunded", and which refunded order has the largest total? Give the count and that order's id.`,
      answer: [wholeNumber(refunded.length), literal(largest.id)],
    };
  },
  fan(variant) {
    const batch = BATCHES[variant];
    const hours = batch.reduce((total, ticket) => total + ticket.hours, 0);
    return {
      message: `Using the crm connector: what is the total of the hours logged across these support tickets? ${batch.map(({ id }) => id).join(", ")}. Give the total as one number.`,
      answer: [wholeNumber(hours)],
    };
  },
};

/**
 * The tasks, each one session of one or more turns.
 * @returns {{task: string, turns: {message: string, answer: RegExp[]}[]}[]}
 */
export function scenarioTasks() {
  const turn = (kind, variant = 0) => REQUESTS[kind](variant);
  return [
    { task: "single-lookup", turns: [turn("single")] },
    { task: "long-chain", turns: [turn("chain")] },
    { task: "large-result", turns: [turn("large")] },
    { task: "fan-out", turns: [turn("fan")] },
    {
      task: "six-turn-session",
      turns: [
        turn("single"),
        turn("chain"),
        turn("large"),
        turn("fan"),
        turn("chain", 1),
        turn("large", 1),
      ],
    },
  ];
}

/** Whether one turn's reply holds everything a right answer holds. */
export const answerCheck = (reply, answer, label = "gives the right answer") =>
  check(
    label,
    answer.every((pattern) => pattern.test(reply)),
    reply.slice(0, 200),
  );
