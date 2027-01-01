import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTLS } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { zstdDecompressSync } from "node:zlib";
import { createAgentSessionServices, createAgentSessionFromServices, SessionManager } from "@earendil-works/pi-coding-agent";
import { health } from "../headroom/launch-agent.ts";
import { probeRequest } from "../headroom/probe-connection.mjs";

const host = "127.0.0.1";
const path = "/backend-api/codex/responses";
const done = 'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n';

async function listen(server) {
	server.listen(0, host);
	await once(server, "listening");
	return server.address().port;
}

// Keep Headroom's actual destination selection, TLS and retries. Terminate
// CONNECT here, never forward it. The OS also denies non-loopback egress.
async function start(t, receive) {
	const cwd = mkdtempSync(join(tmpdir(), "codex-wire-"));
	const env = { HOME: cwd, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HEADROOM_TELEMETRY: "off",
		HEADROOM_EXCLUDE_TOOLS: "bash", HF_HUB_OFFLINE: "1", LITELLM_LOCAL_MODEL_COST_MAP: "True" };
	let child;
	t.after(async () => {
		if (child?.pid && child.exitCode === null && !child.signalCode) {
			child.kill();
			await once(child, "exit");
		}
		rmSync(cwd, { recursive: true, force: true });
	});
	writeFileSync(join(cwd, "tls.cnf"), `[req]
distinguished_name=dn
x509_extensions=ext
prompt=no
[dn]
CN=chatgpt.com
[ext]
subjectAltName=DNS:chatgpt.com,DNS:api.anthropic.com
basicConstraints=CA:TRUE
`);
	execFileSync("/usr/bin/openssl", ["req", "-new", "-newkey", "rsa:2048", "-x509", "-days", "1", "-nodes",
		"-keyout", "key", "-out", "cert", "-config", "tls.cnf"], { cwd, env, stdio: "ignore" });
	const tls = createTLS({ key: readFileSync(join(cwd, "key")), cert: readFileSync(join(cwd, "cert")) }, (req, res) => {
		if (req.headers.host === "api.anthropic.com" && !req.headers.authorization && req.method !== "POST") return res.end("{}");
		assert.equal(req.socket.servername, "chatgpt.com");
		assert.equal(req.headers.host, "chatgpt.com");
		return receive(req, res);
	});
	const tunnel = createServer();
	tunnel.on("connect", (req, socket) => {
		if (!["chatgpt.com:443", "api.anthropic.com:443"].includes(req.url)) return socket.destroy();
		socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		tls.emit("connection", socket);
	});
	const proxy = await listen(tunnel);
	t.after(() => { tunnel.close(); tls.closeAllConnections(); });
	const spare = createServer();
	const port = await listen(spare);
	await new Promise(resolve => spare.close(resolve));
	const binary = realpathSync(execFileSync("mise", ["which", "headroom"], { encoding: "utf8" }).trim());
	env.TIKTOKEN_CACHE_DIR = join(cwd, "tokenizers");
	cpSync(join(binary, "../../lib/python3.13/site-packages/litellm/litellm_core_utils/tokenizers"), env.TIKTOKEN_CACHE_DIR, { recursive: true });
	child = spawn("/usr/bin/sandbox-exec", ["-p", '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))',
		binary, "proxy", "--host", host, "--port", String(port), "--workers", "1", "--mode", "token"], {
		cwd, stdio: "ignore", env: { ...env, HEADROOM_HTTP_PROXY: `http://${host}:${proxy}`, SSL_CERT_FILE: join(cwd, "cert") },
	});
	await once(child, "spawn");
	const endpoint = { url: `http://${host}:${port}`, pid: child.pid, generation: child };
	async function inspect() {
		const status = await health(port);
		if (child.exitCode === null && !child.signalCode && status?.ready && status.config.pid === child.pid) {
			assert.equal(status.version, "0.47.0");
			return endpoint;
		}
	}
	for (let i = 0; i < 200; i++) {
		if (await inspect()) return { port, request: (path, init) => probeRequest(endpoint, inspect, path, init) };
		await sleep(150);
	}
	throw Error("Disposable Headroom not ready");
}

function toolContext(model, output) {
	const name = "inventory";
	return {
		tools: [{ name, description: "Return the complete inventory of all warehouses. ".repeat(25), parameters: { type: "object", properties: {} } }],
		messages: [
			{ role: "user", content: "Check the inventory for missing items", timestamp: 1 },
			{ role: "assistant", provider: model.provider, api: model.api, model: model.id, stopReason: "toolUse", usage: { totalTokens: 1 }, timestamp: 2,
				content: [{ type: "toolCall", name, id: "call_stock|fc_stock", arguments: {} }] },
			{ role: "toolResult", toolName: name, toolCallId: "call_stock|fc_stock", isError: false, timestamp: 3, content: [{ type: "text", text: output }] },
			{ role: "assistant", provider: model.provider, api: model.api, model: model.id, stopReason: "stop", usage: { totalTokens: 1 }, timestamp: 4, content: [{ type: "text", text: "Checked." }] },
			{ role: "user", content: "Which items are out of stock?", timestamp: 5 },
		],
	};
}

function toolCall(name, args) {
	const item = { type: "function_call", id: "fc_test", call_id: "call_test", name, arguments: JSON.stringify(args) };
	return ["response.output_item.added", "response.output_item.done"]
		.map(type => `data: ${JSON.stringify({ type, output_index: 0, item })}\n\n`).join("") + done;
}

function inventory() {
	return Array.from({ length: 1200 }, (_, i) =>
		`2026-01-01 10:00:00 ${i === 318 ? "ERROR Missing item" : "INFO Finished processing item"} sku=${i} warehouse=North status=checked`).join("\n");
}

async function readBody(req) {
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	const raw = Buffer.concat(chunks);
	return JSON.parse(req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw);
}

export async function ordinary(t, dir, extension) {
	const { port } = await start(t, receive);
	const output = inventory();
	let projectId;
	const requests = [];
	async function receive(req, res) {
		assert.equal(req.url, path);
		const body = await readBody(req);
		assert.equal(body.stream, true);
		assert.equal(req.headers["chatgpt-account-id"], "Fixture");
		assert.equal(req.headers["x-headroom-project-id"], undefined);
		assert.equal(req.headers["x-headroom-cwd"], undefined);
		const wire = JSON.stringify([req.headers, body]);
		assert.ok(!wire.includes(dir) && !wire.includes(projectId));
		requests.push(body);
		const value = body.input.find(item => item.type === "function_call_output").output;
		const hash = /(?:<<ccr:|Retrieve (?:more|original): hash=)([a-f0-9]+)/.exec(value)?.[1];
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(requests.length === 1 && hash ? toolCall("headroom_retrieve", { hash }) : done);
	}

	const claim = { "https://api.openai.com/auth": { chatgpt_account_id: "Fixture" } };
	const access = `synthetic.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.test`;
	writeFileSync(join(dir, "auth.json"), JSON.stringify({
		"openai-codex": { type: "oauth", accountId: "Fixture", access, refresh: "synthetic", expires: Date.now() + 3600000 },
	}));
	const original = globalThis.fetch;
	t.mock.method(globalThis, "fetch", (url, init) => {
		assert.equal(new URL(url).origin, `http://${host}:${port}`);
		if (init?.method === "POST") {
			const headers = new Headers(init.headers);
			projectId = headers.get("x-headroom-project-id");
			assert.match(projectId, /^[a-f0-9]{64}$/);
			assert.ok(!headers.has("x-headroom-cwd"));
		}
		return original(url, init);
	});
	const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, resourceLoaderOptions: {
		additionalExtensionPaths: [extension], noSkills: true, noPromptTemplates: true, noThemes: true,
	} });
	assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
	const [model] = await services.modelRuntime.getAvailable("openai-codex");
	const { session } = await createAgentSessionFromServices({ services, model, sessionManager: SessionManager.inMemory(dir), noTools: true });
	t.after(async () => {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
		await services.modelRuntime.dispose();
	});
	await session.bindExtensions({ mode: "tui", uiContext: {
		notify() {}, theme: { fg: (_, text) => text }, setStatus() {}, setWorkingMessage() {}, setWorkingVisible() {},
	} });
	await session.prompt(`/headroom wrap --external --port ${port}`);
	assert.equal(session.model.baseUrl, `http://${host}:${port}/v1`);
	const result = await session.modelRuntime.completeSimple(session.model, toolContext(session.model, output), { sessionId: session.sessionId });
	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.ok(!result.content.some(item => item.type === "toolCall"));
	assert.ok(projectId);
	assert.equal(requests.length, 2);
	const [first, continuation] = requests;
	assert.ok(first.tools.some(tool => tool.name === "headroom_retrieve"));
	assert.ok(first.input.some(item => item.tools?.some(tool => tool.name === "inventory")));
	const compressed = first.input.find(item => item.type === "function_call_output").output;
	assert.match(compressed, /ERROR Missing item sku=318/);
	assert.ok(Buffer.byteLength(compressed) < Buffer.byteLength(output));
	const retrieval = continuation.input.find(item => item.type === "function_call_output" && item.call_id === "call_test");
	const recovered = JSON.parse(retrieval.output).original_content;
	assert.ok(Buffer.from(recovered).equals(Buffer.from(output)), "CCR continuation must restore every byte");
	t.diagnostic(`Inventory UTF-8 bytes: ${Buffer.byteLength(output)} -> ${Buffer.byteLength(compressed)} -> ${Buffer.byteLength(recovered)}`);
}

export async function validate(t, { session, runtime, model, tokens }) {
	const received = [];
	const limited = Promise.withResolvers();
	const retried = Promise.withResolvers();
	const release = Promise.withResolvers();
	async function receive(req, res) {
		const body = await readBody(req);
		const id = req.headers["chatgpt-account-id"];
		assert.equal(req.url, path);
		assert.equal(req.method, "POST");
		assert.ok(tokens.has(id) && req.headers.authorization === `Bearer ${tokens.get(id)}`);
		assert.equal(body.stream, true);
		received.push({ id, body });
		const input = JSON.stringify(body.input);
		if (received.length === 1 || input.includes("direct-limit")) {
			res.writeHead(429, { "retry-after": "2", "content-type": "application/json" });
			res.end('{"error":{"message":"rate limited"}}');
			if (received.length === 1) limited.resolve();
			return;
		}
		if (id === "Work") {
			retried.resolve();
			await release.promise;
		}
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (id === "Work") return res.end(toolCall("inventory", {}));
		if (input.includes("interrupt-only")) return res.end('data: {"type":"response.created","response":{"id":"fixture"}}\n\n');
		res.end(done);
	}
	t.after(release.resolve);
	const { request: proxy } = await start(t, receive);
	const direct = createServer(receive);
	const port = await listen(direct);
	t.after(() => { direct.close(); direct.closeAllConnections(); });
	const local = { url: `http://${host}:${port}`, pid: process.pid, generation: direct };
	const attempts = [];
	let bypass = false;
	// Substitute only the last hop AFTER the guard checked native Pi's URL and headers.
	fetch.mock.mockImplementation((url, init) => {
		assert.equal(url, `https://chatgpt.com${path}`);
		assert.equal(init.redirect, "error");
		attempts.push(init.headers.get("chatgpt-account-id"));
		return bypass ? probeRequest(local, async () => local, path, init) : proxy("/v1/codex/responses", init);
	});
	const disclosures = [];
	await session.bindExtensions({ mode: "tui", uiContext: {
		select: async (title, choices) => { disclosures.push(title); return choices[0]; }, notify() {},
	} });
	const label = () => runtime.getRegisteredNativeProvider("openai-codex").mypacCodexState().label;
	const first = session.prompt("work-only");
	await limited.promise;
	await session.abort();
	await first;
	assert.equal(session.messages.at(-1).stopReason, "aborted");
	await session.prompt("/codex select Personal");
	assert.match(disclosures[0], /After cancellation.*complete or consume the original account's quota/);
	assert.equal(label(), "Personal (override)");
	const transcript = structuredClone(session.messages);
	const events = [];
	session.subscribe(event => events.push(event.type));
	const context = content => ({ messages: [{ role: "user", content, timestamp: 1 }] });
	const result = await runtime.completeSimple(model, context("personal-only"));
	assert.equal(result.stopReason, "stop", result.errorMessage);
	await retried.promise;
	assert.deepEqual(attempts, ["Work", "Personal"]);
	assert.deepEqual(received.map(r => r.id), ["Work", "Personal", "Work"]);
	assert.deepEqual(received[2].body, received[0].body);
	assert.match(JSON.stringify(received[0].body.input), /work-only/);
	assert.doesNotMatch(JSON.stringify(received[1].body.input), /work-only/);
	assert.match(JSON.stringify(received[1].body.input), /personal-only/);
	release.resolve();

	const output = inventory();
	const input = toolContext(model, output);
	bypass = true;
	const baseline = await runtime.complete(model, input);
	assert.equal(baseline.stopReason, "stop", baseline.errorMessage);
	bypass = false;
	const proxied = await runtime.complete(model, input);
	assert.equal(proxied.stopReason, "stop", proxied.errorMessage);
	// No trusted project metadata on the substituted direct route: 0.47 must pass through intact.
	for (const { body } of received.slice(3)) {
		const value = body.input.find(item => item.type === "function_call_output").output;
		assert.ok(value === output, "Expected unmodified inventory");
		assert.ok(!body.tools?.some(tool => tool.name === "headroom_retrieve"));
	}
	t.diagnostic(`No project identity: ${Buffer.byteLength(output)} UTF-8 bytes intact`);

	for (bypass of [true, false]) {
		const interrupted = await runtime.completeSimple(model, context("interrupt-only"));
		assert.equal(interrupted.stopReason, "error");
	}
	assert.deepEqual(attempts, ["Work", ...Array(5).fill("Personal")]);
	assert.deepEqual(received.slice(3).map(r => r.id), Array(4).fill("Personal"));
	// Pi 1.12 independent calls default to zero retries. Do not mask a direct 429.
	bypass = true;
	const quota = await runtime.completeSimple(model, context("direct-limit"));
	assert.equal(quota.stopReason, "error");
	assert.match(quota.errorMessage, /usage limit/);
	assert.deepEqual(attempts.slice(6), ["Personal"]);
	assert.deepEqual(received.slice(7).map(r => r.id), ["Personal"]);
	assert.deepEqual(events, []);
	assert.deepEqual(session.messages, transcript);
	assert.equal(label(), "Personal (override)");
	assert.equal(session.isIdle, true);
}
