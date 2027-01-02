import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionManager } from "@earendil-works/pi-coding-agent";

import { buildWorkflowSessionName } from "../session-names/helpers.ts";
import registerFooterExtension from "./index.ts";
import { HEADROOM_FOOTER_STATE_EVENT } from "../headroom/state.ts";

function createEventBus() {
	const handlers = new Map();
	return {
		emit(channel, data) {
			for (const handler of handlers.get(channel) ?? []) handler(data);
		},
		on(channel, handler) {
			const list = handlers.get(channel) ?? [];
			list.push(handler);
			handlers.set(channel, list);
			return () => handlers.set(channel, (handlers.get(channel) ?? []).filter((item) => item !== handler));
		},
	};
}

function createHarness(mode = "tui", sessionManager, provider = "openai", managed) {
	const events = new Map();
	let footerFactory;
	let footerCalls = 0;
	let renderRequests = 0;
	const eventBus = createEventBus();
	const pi = {
		events: eventBus,
		on: (event, handler) => events.set(event, handler),
		getThinkingLevel: () => "medium",
	};
	const ctx = {
		mode,
		hasUI: mode === "tui" || mode === "rpc",
		model: { provider, id: "test-model", reasoning: true },
		modelRegistry: { isUsingOAuth: () => false, getRegisteredNativeProvider: () => managed },
		getContextUsage: () => undefined,
		sessionManager: sessionManager ?? {
			getCwd: () => "/repo",
			getBranch: () => [],
			getSessionId: () => "abc123456789",
			getSessionName: () => undefined,
			getEntries: () => [],
		},
		ui: {
			setFooter: (factory) => {
				footerCalls++;
				footerFactory = factory;
			},
		},
	};
	let branch = "main";
	let onChange;
	const footerData = {
		getGitBranch: () => branch,
		onBranchChange: callback => { onChange = callback; return () => { onChange = undefined; }; },
	};
	const titles = [];
	const setTitle = title => titles.push(title);
	const tui = { terminal: { setTitle }, requestRender: () => { renderRequests++; } };
	const theme = { fg: (_color, text) => text };

	registerFooterExtension(pi);
	events.get("session_start")({ type: "session_start" }, ctx);
	const footer = footerFactory?.(tui, theme, footerData);

	return {
		eventBus, footer, footerCalls, theme, titles, setTitle, terminal: tui.terminal,
		rebind(reason) {
			events.clear();
			registerFooterExtension(pi);
			events.get("session_start")({ type: "session_start", reason }, ctx);
			this.footer = footerFactory(tui, theme, footerData);
		},
		emit(type, data = {}) { events.get(type)?.({ type, ...data }, ctx); },
		changeBranch(name) { branch = name; onChange?.(); },
		get renderRequests() { return renderRequests; },
		selectModel(provider) {
			const previousModel = ctx.model;
			ctx.model = { ...previousModel, provider };
			events.get("model_select")({ type: "model_select", model: ctx.model, previousModel, source: "set" }, ctx);
		},
		shutdown() {
			events.get("session_shutdown")?.({ type: "session_shutdown", reason: "new" }, ctx);
		},
	};
}

test("title replaces Pi startup and rename writes, follows the branch and releases the terminal", async t => {
	let name;
	const h = createHarness("tui", {
		getCwd: () => "/repo",
		getSessionId: () => "one",
		getBranch: () => [{ type: "message", message: { role: "user", content: "private" } }],
		getSessionName: () => name,
	});
	t.after(() => h.shutdown());
	h.terminal.setTitle("π - repo");
	assert.deepEqual(h.titles, ["repo 💬 · main"]);
	name = "lwot - issue #714";
	h.terminal.setTitle("π - lwot - issue #714 - repo");
	h.emit("session_info_changed", { name });
	assert.equal(h.titles.at(-1), "repo 💬 · main · lwot #714");
	h.changeBranch("me/feature/714");
	assert.equal(h.titles.at(-1), "repo 💬 · feature/714 · lwot #714");
	name = "manual\x07\x1b\u009c\nname";
	h.changeBranch(null);
	assert.equal(h.titles.at(-1), "repo 💬 · manual name");
	name = undefined;
	h.terminal.setTitle("π - repo");
	h.emit("session_info_changed", { name });
	assert.equal(h.titles.at(-1), "repo 💬");
	h.shutdown();
	h.footer.dispose();
	await Promise.resolve();
	assert.equal(h.terminal.setTitle, h.setTitle);
});

test("workflow titles never expose free-form names, even between Pi's native write and the rename event", t => {
	const session = SessionManager.inMemory("/repo");
	const h = createHarness("tui", session);
	t.after(() => h.shutdown());
	for (const [name, expected] of [
		[buildWorkflowSessionName("lwot", "private instruction"), "lwot"],
		[buildWorkflowSessionName("llat", "https://github.com/me/repo\nprivate task"), "llat"],
		["lwot - issue #714 private details", "lwot"],
		["lwot - issue #714", "lwot #714"],
		["llat - PR #717", "llat - PR #717"],
		["lwot - #714", "lwot - #714"],
		["Manual - issue #714", "Manual - issue #714"],
	]) {
		session.appendSessionInfo(name);
		const count = h.titles.length;
		h.terminal.setTitle(`π - ${name} - repo`);
		assert.equal(h.titles.length, count);
		h.emit("session_info_changed", { name });
		assert.equal(h.titles.at(-1), `repo 🌱 · main · ${expected}`);
		assert.equal(session.getSessionName(), name);
	}
	h.terminal.setTitle("π - another extension");
	assert.equal(h.titles.at(-1), "π - another extension");
});

test("invalidation updates the title only when the project circle changes", async t => {
	const { loadThemeFromPath } = await import(new URL("./modes/interactive/theme/theme.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
	const h = createHarness();
	t.after(() => h.shutdown());
	for (const name of ["nightowl", "nord"]) {
		const theme = loadThemeFromPath(`themes/${name}.json`, "truecolor");
		h.theme.getFgAnsi = key => theme.getFgAnsi(key);
		h.footer.invalidate();
		h.footer.invalidate();
	}
	assert.equal(h.titles.length, 3);
	assert.notEqual(h.titles[1], h.titles[2]);
});

test("reload suppresses Pi's synchronous reset and carries only the same session's final error", async t => {
	const h = createHarness();
	t.after(() => h.shutdown());
	h.emit("agent_start");
	h.emit("agent_before_settle", { outcome: "error" });
	h.emit("agent_settled", { aborted: false });
	const count = h.titles.length;
	h.footer.dispose();
	h.terminal.setTitle("π - repo");
	await Promise.resolve();
	assert.equal(h.terminal.setTitle, h.setTitle);
	h.emit("session_shutdown", { reason: "reload" });
	h.rebind("reload");
	assert.equal(h.titles.at(-1), "repo ❌ · main");
	assert.equal(h.titles.length, count);
	h.emit("session_shutdown", { reason: "new" });
	h.footer.dispose();
	h.terminal.setTitle("π - repo");
	h.rebind("new");
	assert.deepEqual(h.titles.slice(count), ["repo 🌱 · main"]);
});

test("a reload with a different session ID cannot inherit an error", async t => {
	const session = SessionManager.inMemory("/repo");
	const h = createHarness("tui", session);
	t.after(() => h.shutdown());
	h.emit("agent_start");
	h.emit("agent_before_settle", { outcome: "error" });
	h.emit("agent_settled", { aborted: false });
	h.footer.dispose();
	await Promise.resolve();
	session.newSession();
	h.rebind("reload");
	assert.equal(h.titles.at(-1), "repo 🌱 · main");
});

test("title stays working across retries and continuations, with temporary prompt overrides", t => {
	const h = createHarness();
	t.after(() => h.shutdown());
	h.emit("agent_start");
	h.emit("agent_end");
	h.emit("agent_start");
	h.emit("agent_before_settle", { outcome: "error", continue: true });
	h.emit("agent_start");
	h.emit("ui_prompt_start");
	h.emit("ui_prompt_end");
	h.emit("agent_before_settle", { outcome: "completed" });
	h.emit("agent_settled", { aborted: false });
	assert.deepEqual(h.titles, ["🌱", "⏳", "💬", "⏳", "💬"].map(icon => `repo ${icon} · main`));
});

test("only final errors stick; cancellation wins with or without a boundary", t => {
	const h = createHarness();
	t.after(() => h.shutdown());
	h.emit("agent_start");
	h.emit("agent_before_settle", { outcome: "error" });
	assert.equal(h.titles.at(-1), "repo ⏳ · main");
	h.emit("agent_settled", { aborted: false });
	h.emit("ui_prompt_start");
	h.emit("ui_prompt_end");
	h.changeBranch("next");
	assert.equal(h.titles.at(-1), "repo ❌ · next");
	for (const boundary of [true, false]) {
		h.emit("agent_start");
		if (boundary) h.emit("agent_before_settle", { outcome: "error" });
		h.emit("agent_settled", { aborted: true });
		assert.equal(h.titles.at(-1), "repo 💬 · next");
	}
});

test("footer refreshes the branch and session name without resolving the checkout again", t => {
	let reads = 0;
	let name;
	const harness = createHarness("tui", {
		getCwd: () => { reads++; return "/repo"; },
		getBranch: () => [],
		getSessionId: () => "123456789",
		getSessionName: () => name,
		getEntries: () => [],
	});
	t.after(() => harness.shutdown());
	assert.match(harness.footer.render(80)[0], /main/);
	const requests = harness.renderRequests;
	name = "lwot - issue #713";
	harness.changeBranch("me/feature/713");
	assert.ok(harness.renderRequests > requests);
	assert.match(harness.footer.render(80)[0], /feature\/713 +12345678 · lwot #713$/);
	harness.changeBranch("detached");
	assert.match(harness.footer.render(80)[0], /detached/);
	assert.equal(reads, 1);
});

test("footer updates Headroom indicator from shared event bus", () => {
	const harness = createHarness();

	assert.match(harness.footer.render(80).join("\n"), /Headroom - \(shared 0\/0%\)/);

	const renders = harness.renderRequests;
	harness.eventBus.emit(HEADROOM_FOOTER_STATE_EVENT, { status: "working", tokensSaved: 1234, compressionPercent: 17.6 });

	assert.equal(harness.renderRequests, renders + 1);
	assert.match(harness.footer.render(80).join("\n"), /Headroom ✓ \(shared 1\.2k\/18%\)/);
	for (const [status, label] of [["bypassed", "bypassed"], ["routing_pending", "pending model switch"]]) {
		harness.eventBus.emit(HEADROOM_FOOTER_STATE_EVENT, { status });
		assert.ok(harness.footer.render(80).join("\n").includes("Headroom " + label));
	}
	harness.footer.dispose();
});

test("footer counts persisted cache warms once across branches", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "mypac-footer-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const session = SessionManager.create("/repo", dir);
	const usage = (input, output, cacheRead, cacheWrite, cost) => ({
		input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: cost, total: cost, totalFromProvider: false },
	});
	const assistantId = session.appendMessage({
		role: "assistant", content: [], api: "anthropic-messages", provider: "anthropic", model: "claude",
		usage: usage(10, 5, 3, 2, 0.015), stopReason: "stop", timestamp: Date.now(),
	});
	const render = () => {
		const { footer } = createHarness("tui", SessionManager.open(session.getSessionFile()));
		try { return footer.render(100).join("\n"); }
		finally { footer.dispose(); }
	};
	assert.match(render(), /↑10 ↓5 R3 W2 \$0\.015/);

	session.appendUsage("cache_warm", "anthropic", "claude", usage(1, 0, 30, 20, 0.015));
	assert.match(render(), /↑11 ↓5 R33 W22 \$0\.030/);

	session.branch(assistantId);
	session.appendUsage("cache_warm", "openai", "gpt", usage(2, 1, 4, 0, 0.002));
	session.appendCompaction("summary", assistantId, 20, undefined, false, usage(3, 2, 0, 0, 0.003));
	assert.match(render(), /↑16 ↓8 R37 W22 \$0\.035/);
});

async function mockQuotaRequests(t) {
	const dir = await mkdtemp(join(tmpdir(), "mypac-footer-auth-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	t.after(async () => {
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		await rm(dir, { recursive: true, force: true });
	});
	await writeFile(join(dir, "auth.json"), JSON.stringify({
		"openai-codex": { access: "fake-codex-token" },
		anthropic: { access: "fake-claude-token" },
	}));
	process.env.PI_CODING_AGENT_DIR = dir;
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const requests = [];
	t.mock.method(globalThis, "fetch", (url, { headers }) => new Promise((resolve) => {
		requests.push({
			url,
			authorization: headers.Authorization,
			async respond(percent) {
				resolve({ ok: true, json: async () => ({
					five_hour: { utilization: percent },
					rate_limit: { primary_window: { used_percent: percent } },
				}) });
				await setImmediate();
			},
		});
	}));
	return requests;
}

test("footer clears old quotas on provider changes and ignores delayed A → B → A responses", async (t) => {
	const requests = await mockQuotaRequests(t);
	const harness = createHarness("tui", undefined, "openai-codex");
	t.after(() => harness.footer.dispose());
	const render = () => harness.footer.render(100).join("\n");

	await requests[0].respond(12);
	assert.match(render(), /Codex usage.*88%/);
	t.mock.timers.tick(5 * 60_000);
	assert.match(render(), /Codex usage.*88%/);
	harness.selectModel("anthropic");
	assert.doesNotMatch(render(), /Codex|Claude/);
	harness.selectModel("openai-codex");
	assert.deepEqual(requests.map(({ url }) => new URL(url).hostname), [
		"chatgpt.com", "chatgpt.com", "api.anthropic.com", "chatgpt.com",
	]);
	assert.ok(requests.every(({ url, authorization }) => authorization === (
		url.includes("chatgpt.com") ? "Bearer fake-codex-token" : "Bearer fake-claude-token"
	)));
	await requests[3].respond(34);
	const renders = harness.renderRequests;
	await requests[2].respond(56);
	await requests[1].respond(78);
	assert.match(render(), /Codex usage.*66%/);
	assert.equal(harness.renderRequests, renders);

	harness.selectModel("openai");
	assert.doesNotMatch(render(), /Codex|Claude/);
	t.mock.timers.tick(5 * 60_000);
	assert.equal(requests.length, 4);
});

test("footer ignores out-of-order refreshes for the same provider", async (t) => {
	const requests = await mockQuotaRequests(t);
	const harness = createHarness("tui", undefined, "openai-codex");
	t.after(() => harness.footer.dispose());

	t.mock.timers.tick(5 * 60_000 - 1);
	assert.equal(requests.length, 1);
	t.mock.timers.tick(1);
	assert.equal(requests.length, 2);
	await requests[1].respond(34);
	await requests[0].respond(12);
	assert.match(harness.footer.render(100).join("\n"), /Codex usage.*66%/);
});

for (const end of ["dispose", "shutdown"]) {
	test(`footer stops refreshing on ${end} and ignores in-flight results`, async (t) => {
		const requests = await mockQuotaRequests(t);
		const harness = createHarness("tui", undefined, "openai-codex");
		t.after(() => harness.footer.dispose());

		if (end === "dispose") harness.footer.dispose();
		else harness.shutdown();
		const renders = harness.renderRequests;
		await requests[0].respond(12);
		assert.doesNotMatch(harness.footer.render(100).join("\n"), /Codex/);
		assert.equal(harness.renderRequests, renders);
		harness.selectModel("anthropic");
		t.mock.timers.tick(5 * 60_000);
		assert.equal(requests.length, 1);
	});
}

test("non-TUI modes never install titles or start quota requests", async (t) => {
	const requests = await mockQuotaRequests(t);
	for (const mode of ["rpc", "print", "json"]) {
		const harness = createHarness(mode, undefined, "openai-codex");
		assert.equal(harness.footerCalls, 0);
		assert.equal(harness.footer, undefined);
		harness.emit("agent_start");
		harness.emit("agent_settled", { aborted: false });
		assert.deepEqual(harness.titles, []);
		harness.selectModel("anthropic");
	}
	t.mock.timers.tick(5 * 60_000);
	assert.equal(requests.length, 0);
});

test("managed Codex never consults ambient auth or shows stale quota during selection", async t => {
	const requests = await mockQuotaRequests(t);
	const late = Promise.withResolvers();
	let state = { label: "Work", usage: () => late.promise };
	const harness = createHarness("tui", undefined, "openai-codex", { mypacCodexState: () => state });
	t.after(() => harness.footer.dispose());
	const render = () => harness.footer.render(150).join("\n");
	const update = next => {
		state = next;
		harness.eventBus.emit("mypac:codex-changed");
	};
	assert.match(render(), /Codex: Work/);
	assert.match(render(), /\(sub\)/);
	update({ label: "pending" });
	assert.match(render(), /Codex: pending/);
	const data = used_percent => ({ rate_limit: { primary_window: { used_percent } } });
	update({ label: "Home (override)", usage: async () => data(37) });
	await setImmediate();
	late.resolve(data(12));
	await setImmediate();
	assert.match(render(), /Codex: Home \(override\).*63%/);
	assert.doesNotMatch(render(), /Work|88%/);
	update({ label: "blocked" });
	assert.match(render(), /Codex: blocked/);
	assert.doesNotMatch(render(), /63%|\(sub\)/);
	assert.deepEqual(requests, []);
});
