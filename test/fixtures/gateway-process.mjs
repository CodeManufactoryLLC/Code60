// Runs one built Code60 backend in its own process, so a browser journey can end it the way a crash
// would. Usage: node gateway-process.mjs <roots directory>, with CODE60_FIXTURE_GATEWAY_ENV holding
// the isolated environment as JSON. Prints {"origin"} once the backend accepts connections.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [directory] = process.argv.slice(2);
const repo = resolve(import.meta.dirname, "../..");
const { startGateway } = await import(pathToFileURL(resolve(repo, "dist/gateway/index.js")).href);
const gateway = await startGateway({
  env: JSON.parse(process.env.CODE60_FIXTURE_GATEWAY_ENV ?? "{}"),
  roots: [directory],
  assets: resolve(repo, "dist/renderer"),
  refreshPath: async (signal) => signal.throwIfAborted(),
});
process.stdout.write(`${JSON.stringify({ origin: gateway.origin })}\n`);
