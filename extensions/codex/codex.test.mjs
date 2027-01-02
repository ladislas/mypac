import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, SessionManager } from "@earendil-works/pi-coding-agent";
import worktree from "../pac-worktree/index.ts";
import { createSubmission } from "../pac-worktree/submission.ts";
import { openCodexAccounts } from "../../lib/codex-accounts.ts";

function headroomExtension(dir) {
	// Use real external health checks without consulting the user's LaunchAgent.
	const path = join(dir, "headroom.ts");
	writeFileSync(path, `
		import { registerHeadroomExtension } from ${JSON.stringify(resolve("extensions/headroom/index.ts"))};
		export default pi => registerHeadroomExtension(pi, { intent: {}, service: { inspect: async () => undefined } });
	`);
	return path;
}

async function fixture(t, { headroom = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "managed-pi-"));
	const cwd = join(dir, "repo");
	execFileSync("git", ["init", cwd], { stdio: "pipe", env: { HOME: dir, PATH: process.env.PATH } });
	const env = { PI_CODING_AGENT_DIR: dir, MYPAC_MANAGED_CODEX: "1", PI_OFFLINE: "1" };
	const prior = { ...process.env };
	Object.assign(process.env, env);
	t.after(() => {
		for (const name in env) if (prior[name] === undefined) delete process.env[name]; else process.env[name] = prior[name];
		rmSync(dir, { recursive: true, force: true });
	});
	const extensions = [resolve("extensions/codex/index.ts")];
	if (headroom) {
		extensions.push(headroomExtension(dir), resolve("extensions/footer/index.ts"));
	}
	const accounts = openCodexAccounts(dir);
	t.after(() => accounts.close());
	const attempts = [];
	const tokens = new Map();
	function login(name) {
		const slot = accounts.createSlot(name);
		const claim = { "https://api.openai.com/auth": { chatgpt_account_id: name } };
		const access = `synthetic.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.test`;
		tokens.set(name, access);
		writeFileSync(join(dir, "codex-accounts", `${slot}.json`), JSON.stringify({
			"openai-codex": { type: "oauth", accountId: name, access, refresh: "synthetic", expires: Date.now() + 3600000 },
		}), { mode: 0o600 });
		return accounts.identity(slot);
	}
	const work = login("Work");
	const personal = login("Personal");
	const quota = {};
	t.mock.method(globalThis, "fetch", async (url, init) => {
		if (url === "https://chatgpt.com/backend-api/wham/usage") return quota.respond(init);
		const headers = new Headers(init.headers);
		const id = headers.get("chatgpt-account-id");
		attempts.push([url, id, headers.get("authorization") === `Bearer ${tokens.get(id)}`, init.redirect]);
		return new Response('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n', { headers: { "content-type": "text/event-stream" } });
	});
	await accounts.setDefault(cwd, work);
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	async function createRuntime({ sessionManager, sessionStartEvent, cwd: workspace = cwd }) {
		const services = await createAgentSessionServices({ cwd: workspace, agentDir: dir, resourceLoaderOptions: {
			additionalExtensionPaths: extensions, noSkills: true, noPromptTemplates: true, noThemes: true,
		} });
		assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
		const [model] = await services.modelRuntime.getAvailable("openai-codex");
		assert.ok(model, "configured Codex catalog");
		const result = await createAgentSessionFromServices({ services, model, sessionManager, sessionStartEvent, noTools: true });
		return { ...result, services, diagnostics: services.diagnostics };
	}
	const { session } = await createRuntime({ sessionManager: SessionManager.create(cwd, join(dir, "sessions")) });
	const { model, modelRuntime: runtime } = session;
	t.after(async () => {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
		await runtime.dispose();
	});
	return { dir, cwd, accounts, work, personal, session, model, runtime, attempts, tokens, quota, createRuntime };
}

test("disposable Headroom: ordinary Pi Codex recovers tool output over SSE", {
	skip: process.platform !== "darwin" || process.env.PAC_CODEX_TRANSPORT_PROBE !== "1", timeout: 60000,
}, async t => {
	const dir = mkdtempSync(join(tmpdir(), "ordinary-pi-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = { ...process.env, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1" };
	delete env.MYPAC_MANAGED_CODEX;
	t.mock.property(process, "env", env);
	const { ordinary } = await import("./headroom-probe.mjs");
	await ordinary(t, dir, headroomExtension(dir));
});

test("disposable Headroom: cancelled retries, account isolation and tool output at the TLS upstream", {
	skip: process.platform !== "darwin" || process.env.PAC_CODEX_TRANSPORT_PROBE !== "1", timeout: 60000,
}, async t => {
	const { validate } = await import("./headroom-probe.mjs");
	await validate(t, await fixture(t));
});

test("managed one-go requires the original store and a ready child guard before claiming", async t => {
	const { dir, cwd, session, createRuntime, accounts, personal, attempts } = await fixture(t);
	const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe", env: { HOME: dir, PATH: process.env.PATH } });
	git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "initial");
	const workspace = join(dir, "child");
	git("worktree", "add", "--detach", workspace);
	await session.bindExtensions({ mode: "tui" });
	const prompt = "/pac-lwot https://github.com/ladislas/mypac/issues/633";
	const id = createSubmission(workspace, prompt, session.sessionManager);
	const sent = [], errors = [];
	let start;
	worktree({
		registerCommand() {}, registerEntryRenderer() {}, on(name, handler) { if (name === "session_start") start = handler; },
		getCommands: () => [{ name: "pac-lwot", source: "prompt" }],
		sendUserMessage: text => sent.push(text), appendEntry: (_, entry) => errors.push(entry.detail),
	});
	let manager = SessionManager.create(workspace, join(dir, "sessions"));
	const launch = () => {
		process.env.PAC_WORKTREE_SUBMIT_ID = id;
		start({ reason: "startup" }, { mode: "tui", cwd: workspace, sessionManager: manager });
	};
	delete process.env.MYPAC_MANAGED_CODEX;
	launch();
	assert.deepEqual(sent, []);
	assert.match(errors.at(-1), /MYPAC_MANAGED_CODEX/);
	process.env.MYPAC_MANAGED_CODEX = "1";
	launch();
	assert.deepEqual(sent, []);
	async function open(select) {
		manager = SessionManager.create(workspace, join(dir, "sessions"));
		const child = (await createRuntime({ cwd: workspace, sessionManager: manager })).session;
		t.after(async () => {
			await child.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			child.dispose();
			await child.modelRuntime.dispose();
		});
		await child.bindExtensions({ mode: "tui", uiContext: { select, notify() {} } });
		return child.modelRuntime.getProvider("openai-codex").mypacCodexState().label;
	}
	// A fully active guard with identical accounts in another profile is insufficient.
	process.env.PI_CODING_AGENT_DIR = join(dir, "other");
	cpSync(join(dir, "codex-accounts"), join(dir, "other", "codex-accounts"), { recursive: true });
	chmodSync(join(dir, "other", "codex-accounts"), 0o700);
	assert.equal(await open(), "Work");
	launch();
	assert.deepEqual(sent, []);
	process.env.PI_CODING_AGENT_DIR = dir;
	await accounts.setDefault(cwd, null);
	let asked = false;
	assert.equal(await open(async () => { asked = true; launch(); return "Cancel"; }), "blocked");
	assert.ok(asked);
	launch();
	assert.deepEqual(sent, []);
	await accounts.setDefault(cwd, personal);
	assert.equal(await open(), "Personal");
	launch();
	launch();
	assert.deepEqual(sent, [prompt]);
	assert.deepEqual(attempts, []);
});

function offline(home) {
	// Pi installs Undici before loading extensions. Deny sockets independently
	// of fetch, even if the simulator fails to load or is replaced.
	const path = join(home, "offline.mjs");
	writeFileSync(path, `
		import { Socket } from "node:net";
		Socket.prototype.connect = () => { throw new Error("Network disabled in managed Pi test"); };
	`);
	return ["--import", path];
}

test("bundled print and JSON refuse missing consent before sending a prompt", t => {
	const home = mkdtempSync(join(tmpdir(), "managed-cli-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	execFileSync("git", ["init", home], { stdio: "pipe", env: { HOME: home, PATH: process.env.PATH } });
	for (const mode of ["text", "json"]) {
		const result = spawnSync(process.execPath, [
			...offline(home), resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
			"--offline", "--no-session", "-e", resolve("extensions/codex/index.ts"),
			"--provider", "openai-codex", "--model", "gpt-6-luna", "--mode", mode, "-p", "hello",
		], { cwd: home, env: { HOME: home, PATH: process.env.PATH, PI_OFFLINE: "1", MYPAC_MANAGED_CODEX: "1" }, encoding: "utf8", timeout: 10000 });
		assert.match(result.stderr + result.stdout, /codex select/i);
		assert.equal(result.status, 1);
	}
});

const context = { messages: [{ role: "user", content: "independent", timestamp: 1 }] };
const direct = id => ["https://chatgpt.com/backend-api/codex/responses", id, true, "error"];

test("Pi session and both independent registry paths use guarded direct SSE", async t => {
	const { session, runtime, attempts, model } = await fixture(t);
	await session.bindExtensions({ mode: "print" });
	await session.prompt("hello");
	assert.deepEqual(attempts, [direct("Work")]);
	await assert.rejects(session.agent.prompt("unreserved"), /admission/);
	assert.equal(await runtime.getAuth(model), undefined);
	assert.equal(runtime.getRegisteredNativeProvider("openai-codex").mypacHeadroomAllows("anthropic"), false);
	assert.equal((await runtime.completeSimple({ ...model, provider: "anthropic" }, context)).stopReason, "error");
	for (const method of ["complete", "completeSimple"]) {
		const result = await runtime[method](model, context);
		assert.equal(result.stopReason, "stop", result.errorMessage);
		for (const options of [{ apiKey: "other" }, { disableContinuation: true }]) {
			assert.equal((await runtime[method](model, context, options)).stopReason, "error");
		}
	}
	const started = Promise.withResolvers();
	const release = Promise.withResolvers();
	const pending = runtime.complete(model, context, { onPayload: async () => {
		started.resolve();
		await release.promise;
	} });
	await started.promise;
	assert.equal(session.isIdle, true);
	await assert.rejects(session.reload(), /idle/);
	release.resolve();
	assert.equal((await pending).stopReason, "stop");
	await runtime.setRuntimeApiKey("openai-codex", "other");
	assert.equal((await runtime.complete(model, context)).stopReason, "error");
	assert.deepEqual(attempts, Array(4).fill(direct("Work")));
});

test("unbound managed Pi reports the actual account and bypasses even a replaced external listener", async t => {
	const requests = [];
	async function listen(port = 0) {
		const server = createServer((req, res) => {
			requests.push([req.method, req.url, !!req.headers.authorization, !!req.headers["chatgpt-account-id"]]);
			res.end(JSON.stringify({ service: "headroom-proxy", status: "healthy", ready: true, config: { exclude_tools: ["bash"] } }));
		});
		server.listen(port, "127.0.0.1");
		await once(server, "listening");
		t.after(() => server.close());
		return server;
	}
	const first = await listen();
	const { port } = first.address();
	const { session, accounts, cwd, work, runtime, model, attempts, quota } = await fixture(t, { headroom: true });
	await accounts.setDefault(cwd, null);
	await accounts.setDefault(null, work);
	const notices = [];
	const errors = [];
	const late = Promise.withResolvers();
	const usage = used_percent => Response.json({ rate_limit: { primary_window: { used_percent } } });
	quota.respond = init => new Headers(init.headers).get("chatgpt-account-id") === "Work" ? late.promise : usage(37);
	const theme = { fg: (_, text) => text };
	let footer;
	const render = () => footer.render(200).join("\n");
	await session.bindExtensions({ mode: "tui", onError: event => errors.push(event.error), uiContext: {
		select: async (_, choices) => choices[0], notify: message => notices.push(message),
		setWorkingMessage() {}, setWorkingVisible() {}, setStatus() {}, theme,
		setFooter(factory) {
			footer = factory({ requestRender() {}, terminal: { setTitle() {} } }, theme, { getGitBranch: () => "main", onBranchChange: () => () => {} });
		},
	} });
	await session.prompt(`/headroom wrap --external --port ${port}`);
	assert.deepEqual(errors, []);
	assert.match(notices.at(-1), /guarded direct SSE/);
	assert.match(render(), /Codex: Work/);
	assert.match(render(), /Headroom bypassed/);
	await session.prompt("first");
	await new Promise(resolve => first.close(resolve));
	await listen(port);
	await session.prompt("/codex select Personal");
	late.resolve(usage(96));
	for (const method of ["stream", "streamSimple"]) {
		const forged = { ...model, baseUrl: `http://127.0.0.1:${port}/v1` };
		assert.equal((await runtime[method](forged, context).result()).stopReason, "error");
		assert.equal((await runtime[method](model, context).result()).stopReason, "stop");
	}
	await session.prompt("/headroom status");
	assert.deepEqual(errors, []);
	assert.match(notices.at(-1), /Headroom: bypassed[\s\S]*guarded direct SSE/);
	assert.doesNotMatch(notices.at(-1), /Tokens removed|Average compression/);
	assert.match(render(), /Codex: Personal \(override\).*63%/);
	assert.match(render(), /Headroom bypassed/);
	assert.deepEqual(attempts, [direct("Work"), direct("Personal"), direct("Personal")]);
	assert.deepEqual(requests, Array(2).fill(["GET", "/health", false, false]));
});

test("TUI switches, stale quota, reload consent and native summaries share the live guard", async t => {
	const { session, attempts, runtime, model, dir, quota } = await fixture(t);
	const errors = [];
	let select = async (_, options) => options[0];
	const state = () => runtime.getRegisteredNativeProvider("openai-codex").mypacCodexState();
	await session.bindExtensions({
		mode: "tui", onError: event => errors.push(event.error),
		uiContext: { select: (...args) => select(...args), notify() {}, confirm: async () => true },
	});
	assert.equal(state().label, "Work");
	const first = session.prompt("hello");
	await session.prompt("/codex select Personal");
	await first;
	assert.match(errors.pop(), /idle/);
	const late = Promise.withResolvers();
	let quotaId;
	quota.respond = async init => {
		quotaId = new Headers(init.headers).get("chatgpt-account-id");
		return late.promise;
	};
	const old = state().usage();
	assert.equal(quotaId, "Work");
	await session.prompt("/codex select Personal");
	assert.equal(state().label, "Personal (override)");
	late.resolve(Response.json({ rate_limit: { primary_window: { used_percent: 47 } } }));
	assert.equal(await old, undefined);
	await session.prompt("next");
	const opened = Promise.withResolvers();
	const choice = Promise.withResolvers();
	select = async (title, options) => {
		assert.match(title, /Current: Personal/);
		opened.resolve();
		await choice.promise;
		return options.at(-1);
	};
	const reload = session.reload();
	await opened.promise;
	assert.equal(state().label, "pending");
	await assert.rejects(session.prompt("no"), /codex select/i);
	await assert.rejects(session.compact(), /codex select/i);
	await assert.rejects(session.navigateTree("no", { summarize: true }), /codex select/i);
	assert.equal((await runtime.complete(model, context)).stopReason, "error");
	choice.resolve();
	await reload;
	assert.equal(state().label, "blocked");
	await assert.rejects(session.summarizeForBugReport({}), /codex select/i);
	select = async (_, options) => options[0];
	await session.prompt("/codex default");
	assert.equal(state().label, "Work");
	assert.equal(runtime.getRegisteredNativeProvider("openai-codex").mypacHeadroomAllows("anthropic"), false);
	await session.summarizeForBugReport({}).catch(error => assert.match(error.message, /empty|summary/i));
	assert.deepEqual(attempts, [direct("Work"), direct("Personal"), direct("Work")]);
	writeFileSync(join(dir, "auth.json"), '{"openai-codex":{}}');
	await assert.rejects(session.prompt("no"), /ambient/);
	assert.equal(state().label, "blocked");
	assert.deepEqual(errors, []);
});

for (const mode of ["rpc", "json", "print"]) {
	test(`${mode} refuses saved override consent, including independent and queued work`, async t => {
		const { session, runtime, model, attempts, accounts, personal, cwd } = await fixture(t);
		const handle = accounts.openSession({ session, cwd: () => cwd, fetch });
		await handle.activate();
		session.sessionManager.appendMessage(context.messages[0]);
		await handle.switchTo(personal.slot, { select: async (_, choices) => choices[0] });
		handle.close();
		await session.bindExtensions({ mode });
		for (const send of ["prompt", "steer", "followUp"]) await assert.rejects(session[send]("no"), /codex select/i);
		assert.equal((await runtime.completeSimple(model, context)).stopReason, "error");
		assert.deepEqual(attempts, []);
	});
}

test("bundled Pi uses the named default for a real print prompt with external traffic disabled", async t => {
	const { dir, cwd } = await fixture(t);
	const simulator = join(dir, "local.js");
	writeFileSync(simulator, `
		export default function () {
			globalThis.fetch = async (url, init) => {
				const headers = new Headers(init.headers);
				if (url !== "https://chatgpt.com/backend-api/codex/responses" || init.redirect !== "error"
					|| headers.get("chatgpt-account-id") !== "Work" || !headers.get("authorization")?.startsWith("Bearer synthetic.")) {
					throw new Error("unexpected request");
				}
				process.stderr.write("verified direct SSE");
				return new Response('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\\n\\n', { headers: { "content-type": "text/event-stream" } });
			};
		}
	`);
	const result = spawnSync(process.execPath, [
		...offline(dir), resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
		"--offline", "--no-session", "-e", simulator, "-e", resolve("extensions/codex/index.ts"),
		"--provider", "openai-codex", "--model", "gpt-6-luna", "-p", "hello",
	], { cwd, env: { HOME: dir, PATH: process.env.PATH, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: dir, MYPAC_MANAGED_CODEX: "1" }, encoding: "utf8", timeout: 10000 });
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stderr, /verified direct SSE/);
});

test("TUI sign-in, binding changes and recovery preserve unrelated ambient auth", async t => {
	const { session, accounts, dir, cwd, attempts } = await fixture(t);
	const ambient = join(dir, "auth.json");
	const unrelated = '{"other":{"type":"api_key","key":"synthetic"}}';
	writeFileSync(ambient, unrelated);
	const errors = [];
	const notices = [];
	t.mock.method(globalThis, "fetch", async url => {
		switch (new URL(url).pathname) {
			case "/api/accounts/deviceauth/usercode": return Response.json({ device_auth_id: "device", user_code: "code", interval: 1 });
			case "/api/accounts/deviceauth/token": return Response.json({ authorization_code: "code", code_verifier: "test" });
			case "/oauth/token": {
				const claim = { "https://api.openai.com/auth": { chatgpt_account_id: "new" } };
				return Response.json({ access_token: `synthetic.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.test`, refresh_token: "synthetic", expires_in: 3600 });
			}
			default: throw new Error("Unexpected request");
		}
	});
	await session.bindExtensions({ mode: "tui", onError: event => errors.push(event.error), uiContext: {
		select: async (_, choices) => choices.find(label => /Device code|Return to default/.test(label)),
		confirm: async () => true, notify: message => notices.push(message),
	} });
	await session.prompt("/codex login New");
	assert.ok(notices.some(message => message.includes("/logout")));
	await session.prompt("/codex repo New");
	assert.equal((await accounts.resolveDefault(cwd)).accountId, "new");
	await assert.rejects(session.prompt("no silent change"), /default changed/);
	await session.prompt("/codex select");
	const provider = session.modelRuntime.getRegisteredNativeProvider("openai-codex");
	assert.equal(provider.mypacCodexState().label, "New");
	await session.prompt("/codex global Personal");
	await session.prompt("/codex clear repo");
	assert.equal((await accounts.resolveDefault(cwd)).accountId, "Personal");
	assert.equal(provider.mypacHeadroomAllows("anthropic"), false);
	await session.prompt("/codex select");
	assert.equal(provider.mypacHeadroomAllows("anthropic"), true);
	await session.prompt("/codex logout New");
	assert.throws(() => accounts.identity(accounts.slots().at(-1).slot), /login/);
	assert.equal(readFileSync(ambient, "utf8"), unrelated);
	assert.deepEqual(attempts, []);
	assert.deepEqual(errors, []);
});

test("Pi branch summaries and manual compaction stay on the confirmed session account", async t => {
	const { session, attempts } = await fixture(t);
	await session.bindExtensions({ mode: "tui", uiContext: { select: async (_, choices) => choices[0], notify() {} } });
	await session.prompt("first");
	const target = session.sessionManager.getLeafId();
	await session.prompt("second");
	await session.prompt("/codex select Personal");
	await session.navigateTree(target, { summarize: true });
	assert.deepEqual(attempts, [direct("Work"), direct("Work"), direct("Personal")]);
	await session.prompt("third");
	await session.compact();
	assert.deepEqual(attempts.slice(3), [direct("Personal"), direct("Personal")]);
});

test("an ordinary unbound transcript stays usable but cannot be assigned to Codex", async t => {
	const { session, accounts, cwd, runtime, model, attempts } = await fixture(t);
	await accounts.setDefault(cwd, null);
	const [ordinary] = runtime.getModels("openai");
	await runtime.setRuntimeApiKey("openai", "synthetic");
	await session.setModel(ordinary, { persist: false });
	session.sessionManager.appendMessage(context.messages[0]);
	await session.bindExtensions({ mode: "print" });
	assert.ok(await runtime.getAuth(ordinary));
	assert.equal((await runtime.completeSimple(model, context)).stopReason, "error");
	assert.deepEqual(attempts, []);
});

test("a next-turn message arriving during consent stays with the original account", async t => {
	const { session, attempts } = await fixture(t);
	// A client can retain Pi's native method before the instance adapter is installed.
	const enqueue = session.sendCustomMessage.bind(session);
	const errors = [];
	const consent = Promise.withResolvers();
	const answer = Promise.withResolvers();
	await session.bindExtensions({
		mode: "tui", onError: event => errors.push(event.error),
		uiContext: { notify() {}, select: async (_, choices) => {
			consent.resolve();
			await answer.promise;
			return choices[0];
		} },
	});
	const change = session.prompt("/codex select Personal");
	await consent.promise;
	const message = { customType: "fixture", content: "queued for Work", display: false };
	await assert.rejects(session.sendCustomMessage(message, { deliverAs: "nextTurn" }), /select/i);
	await enqueue(message, { deliverAs: "nextTurn" });
	assert.equal(session.pendingMessageCount, 0);
	assert.equal(session.agent.hasQueuedMessages(), false);
	answer.resolve();
	await change;
	assert.deepEqual(attempts, []);
	await session.prompt("consume queue");
	assert.ok(session.messages.some(item => item.content === message.content));
	assert.deepEqual(attempts, [direct("Work")]);
	assert.match(errors.pop(), /idle/);
	await session.prompt("/codex select Personal");
	await session.prompt("deliberate new work");
	assert.deepEqual(attempts, [direct("Work"), direct("Personal")]);
});

async function competingWindow(t) {
	const { session: owner, dir, cwd, createRuntime, attempts, accounts } = await fixture(t);
	await owner.bindExtensions({ mode: "tui", uiContext: { select: async (_, choices) => choices[0], notify() {} } });
	await owner.prompt("original");
	await owner.prompt("/codex select Personal");
	const file = owner.sessionFile;
	const second = await createAgentSessionRuntime(createRuntime, {
		cwd, agentDir: dir, sessionManager: SessionManager.open(file),
	});
	t.after(async () => {
		await second.dispose();
		await second.services.modelRuntime.dispose();
	});
	return { owner, second, file, attempts, accounts };
}

test("a competing TUI can explicitly fork, then independently cancel or confirm its account", async t => {
	const { owner, second, file, attempts, accounts } = await competingWindow(t);
	const original = readFileSync(file, "utf8");
	const notices = [];
	const disclosures = [];
	const errors = [];
	let fork = false;
	const bind = session => session.bindExtensions({
		mode: "tui",
		uiContext: {
			notify: message => notices.push(message),
			confirm: async () => fork,
			select: async (title, choices) => {
				disclosures.push(title);
				return choices.find(choice => choice.startsWith(disclosures.length === 1 ? "Cancel" : "Return"));
			},
		},
		commandContextActions: { switchSession: second.switchSession.bind(second) },
		onError: event => errors.push(event.error),
	});
	second.setRebindSession(bind);
	await bind(second.session);
	assert.match(notices[0], /already has a writer.*\/codex fork/i);
	await assert.rejects(second.session.prompt("blocked"), /\/codex fork/);
	await second.session.prompt("/codex fork");
	assert.equal(second.session.sessionFile, file);
	assert.deepEqual(disclosures, []);
	fork = true;
	await second.session.prompt("/codex fork");
	assert.notEqual(second.session.sessionFile, file);
	assert.equal(second.session.sessionManager.getHeader().parentSession, file);
	assert.match(disclosures[0], /Current: Personal/);
	await assert.rejects(second.session.prompt("still blocked"), /codex select/i);
	assert.deepEqual(attempts, [direct("Work")]);
	for (const session of [owner, second.session]) {
		assert.throws(() => accounts.openSession({ session, cwd: () => session.sessionManager.getCwd(), fetch }), /already has a writer/);
	}
	await second.session.prompt("/codex select");
	await second.session.prompt("fork only");
	assert.equal(readFileSync(file, "utf8"), original);
	assert.deepEqual(errors, []);
	await owner.prompt("owner only");
	assert.deepEqual(attempts, [direct("Work"), direct("Work"), direct("Personal")]);
});

test("noninteractive writer conflicts recommend closing the writer or forking in the TUI, not selection", async t => {
	const { second, attempts } = await competingWindow(t);
	await second.session.bindExtensions({ mode: "rpc" });
	for (const text of ["blocked", "/codex fork"]) {
		await assert.rejects(second.session.prompt(text), error => {
			assert.match(error.message, /close.*writer.*\/codex fork/i);
			assert.doesNotMatch(error.message, /codex select/i);
			return true;
		});
	}
	assert.deepEqual(attempts, [direct("Work")]);
});
