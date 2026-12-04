/**
 * Live smoke test: spawns the built agent (dist/commuter/index.js) over stdio, talks ACP to it like an
 * editor would, and exercises a real model with your own key.
 *
 *   npm run build && npm run smoke:commuter -- [provider/model-id]
 *
 * Costs a fraction of a cent on a small model.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cwd = mkdtempSync(join(tmpdir(), "code60-smoke-"));
// Let even a short conversation be compacted.
mkdirSync(join(cwd, ".pi"), { recursive: true });
writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));

const child = spawn(process.execPath, [join(root, "dist", "commuter", "index.js")], { cwd, stdio: ["pipe", "pipe", "inherit"] });
const stream = acp.ndJsonStream(
	Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
	Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
);

const updates: acp.SessionUpdate[] = [];
const ext: Array<{ method: string; params: any }> = [];
const conn = acp
	.client({ name: "code60-smoke" })
	.onNotification("session/update", (ctx) => {
		updates.push(ctx.params.update);
	})
	.onRequest("session/request_permission", () => ({ outcome: { outcome: "selected", optionId: "allow" } }))
	.onNotification("*", (ctx) => {
		if (ctx.method.startsWith("_code60/")) ext.push({ method: ctx.method, params: ctx.params });
	})
	.connect(stream);
const agent = conn.agent;

const check = (ok: boolean, label: string) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) process.exitCode = 1;
};
const lastUsage = () => updates.filter((u): u is Extract<acp.SessionUpdate, { sessionUpdate: "usage_update" }> => u.sessionUpdate === "usage_update").at(-1);
const settle = () => new Promise((r) => setTimeout(r, 100));

try {
	const init = await agent.request("initialize", {
		protocolVersion: acp.PROTOCOL_VERSION,
		clientCapabilities: { session: { compaction: {}, notices: {} } },
	});
	check(init.agentInfo?.name === "code60-agent", `initialize: ${init.agentInfo?.name} ${init.agentInfo?.version}`);

	const { sessionId } = await agent.request("session/new", { cwd, mcpServers: [] });
	const call = <R = any>(method: string, params: Record<string, unknown> = {}) => agent.request<R>(`_code60/${method}`, { sessionId, ...params });

	const { models } = await call<{ models: Array<{ id: string; priced: boolean }> }>("list_models");
	const preferred = [process.argv[2], /haiku/, /gpt-.*mini/, /flash/].filter(Boolean);
	let model: string | undefined;
	for (const p of preferred) {
		model = typeof p === "string" ? models.find((m) => m.id === p)?.id : models.find((m) => m.priced && (p as RegExp).test(m.id))?.id;
		if (model) break;
	}
	model ??= models[0]?.id;
	if (!model) throw new Error("No models available: configure a provider key for pi");
	await call("set_model", { model });
	console.log(`      model: ${model}`);

	const prompt = (text: string) => agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
	const r1 = await prompt("In two sentences, explain what a context window is.");
	const r2 = await prompt("Now say the same thing in one sentence.");
	await settle();
	const errors = [r1, r2].map((r) => (r._meta?.code60 as any)?.error).filter(Boolean);
	if (errors.length) throw new Error(`Model call failed (check the key for ${model}): ${errors[0]}`);
	check(r1.stopReason === "end_turn" && r2.stopReason === "end_turn", "two prompts completed");
	const turn = (r2._meta?.code60 as any)?.usage?.turn;
	check(turn?.tokens?.total > 0, `per-turn usage in _meta: ${turn?.tokens?.total} tokens, $${turn?.costUsd?.toFixed(6)}`);
	const before = lastUsage();
	check(!!before && before.used > 0 && (before.cost?.amount ?? 0) > 0, `usage_update before compaction: ${before?.used}/${before?.size}, $${before?.cost?.amount.toFixed(6)}`);

	const r3 = await prompt("/compact keep only the final one-sentence definition");
	await settle();
	const comp = updates.filter((u) => u.sessionUpdate === "compaction_update").map((u: any) => u.status);
	check(r3.stopReason === "end_turn" && comp.includes("completed"), `/compact via ACP: compaction_update ${comp.join(" -> ")}`);
	check(ext.some((e) => e.method === "_code60/compaction" && e.params.status === "completed"), "_code60/compaction notification");

	await prompt("Reply with just the word: ok");
	await settle();
	const after = lastUsage();
	check(!!after && !!before && after.used < before.used, `context shrank after compaction: ${before?.used} -> ${after?.used}`);
	check(!!after && !!before && after.cost!.amount > before.cost!.amount, `cumulative cost kept rising: $${after?.cost?.amount.toFixed(6)}`);

	const snap = await call("usage");
	check(snap.session.costUsd > 0 && snap.priced, `_code60/usage snapshot: ${snap.session.tokens.total} tokens, $${snap.session.costUsd.toFixed(6)}`);
} catch (err) {
	console.error(err);
	process.exitCode = 1;
} finally {
	conn.close();
	child.kill();
	rmSync(cwd, { recursive: true, force: true });
}
