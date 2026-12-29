import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import assert from "node:assert/strict";
import { registerHeadroomExtension } from "./index.ts";
import { HeadroomRuntime } from "./runtime.ts";
import { HEADROOM_FOOTER_STATE_EVENT } from "./state.ts";

class MemoryLeaseStore {
	constructor() {
		this.leases = [];
	}

	async acquire(lease) {
		this.leases = this.leases.filter((entry) => entry.instanceId !== lease.instanceId);
		this.leases.push(lease);
	}

	async release(instanceId) {
		this.leases = this.leases.filter((entry) => entry.instanceId !== instanceId);
	}

	async getActiveLeases(port) {
		return this.leases.filter((entry) => entry.port === port);
	}
}

function createHarness(harnessOptions = {}) {
	const commands = new Map();
	const events = new Map();
	const configs = new Map();
	const modelRegistry = harnessOptions.modelRegistry ?? {
		getRegisteredProviderConfig: (name) => configs.get(name),
		getRegisteredNativeProvider: () => undefined,
		registerProvider: (name, config) => configs.set(name, config),
		unregisterProvider: (name) => configs.delete(name),
	};
	const registered = [];
	const unregistered = [];
	const selectedModels = [];
	const selectedThinkingLevels = [];
	const notifications = [];
	const statuses = [];
	const calls = [];
	const footerEvents = [];
	const proxies = [];
	const pi = {
		registerCommand(name, definition) {
			commands.set(name, definition);
		},
		on(event, handler) {
			events.set(event, handler);
		},
		registerProvider(provider, config) {
			harnessOptions.registerProvider?.(provider, config);
			modelRegistry.registerProvider(provider, config);
			registered.push({ provider, config });
		},
		unregisterProvider(provider) {
			harnessOptions.unregisterProvider?.(provider);
			modelRegistry.unregisterProvider(provider);
			unregistered.push(provider);
		},
		getThinkingLevel: () => harnessOptions.thinkingLevel ?? "high",
		setThinkingLevel: (level) => selectedThinkingLevels.push(level),
		setModel: async (model) => {
			selectedModels.push(model);
			return harnessOptions.setModelResult ?? true;
		},
		events: {
			emit: (channel, data) => footerEvents.push({ channel, data }),
			on: () => () => {},
		},
	};
	const createProxy = (options) => {
		const proxy = {
			options,
			baseUrl: `http://127.0.0.1:${options.port}`,
			isManaged: true,
			stopped: false,
			ensureRunning: async (onStatus) => harnessOptions.ensureRunning?.(proxy, onStatus) ?? { ok: true, managed: true },
			stop: async () => {
				proxy.stopped = true;
			},
			health: async () => harnessOptions.health?.(proxy) ?? { status: "healthy", config: { exclude_tools: ["bash"] } },
			stats: async () => harnessOptions.stats?.(proxy) ?? {},
		};
		proxies.push(proxy);
		return proxy;
	};
	const runtime = harnessOptions.runtime ?? new HeadroomRuntime(createProxy, { leaseStore: harnessOptions.leaseStore ?? new MemoryLeaseStore() });
	const ctx = {
		modelRegistry,
		mode: harnessOptions.mode ?? "tui",
		hasUI: harnessOptions.hasUI ?? true,
		model: { provider: "openai-codex", id: "gpt-5" },
		waitForIdle: async () => {
			calls.push("waitForIdle");
			await harnessOptions.waitForIdle?.();
		},
		ui: {
			theme: { fg: (_style, text) => text },
			setStatus: (key, value) => {
				calls.push(`setStatus:${value}`);
				statuses.push({ key, value });
			},
			setWorkingMessage: (message) => calls.push(`setWorkingMessage:${message ?? ""}`),
			setWorkingVisible: (visible) => calls.push(`setWorkingVisible:${visible}`),
			notify: (message, level) => notifications.push({ message, level }),
		},
	};

	registerHeadroomExtension(pi, createProxy, runtime, { readGlobalSettings: harnessOptions.readGlobalSettings ?? (async () => harnessOptions.globalSettings ?? {}) });
	return { commands, events, registered, unregistered, selectedModels, selectedThinkingLevels, notifications, statuses, proxies, footerEvents, calls, ctx, runtime };
}

test("managed Codex stays direct across external wrap, reload, session switch, stop and exit", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "headroom-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const registry = new ModelRegistry(await ModelRuntime.create({
		authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models"),
	}));
	const model = { provider: "openai-codex", id: "synthetic", api: "openai-codex-responses", baseUrl: "https://direct.invalid" };
	let unbound = false;
	const guard = {
		id: model.provider, name: "Synthetic guard",
		mypacHeadroomAllows: (name) => unbound || name === "anthropic",
		getModels: () => [model],
		auth: { apiKey: { check: () => ({ type: "api_key" }), resolve: () => ({ auth: { apiKey: "synthetic" } }) } },
		stream(request) {
			const stream = createAssistantMessageEventStream();
			stream.end({ role: "assistant", content: [{ type: "text", text: request.baseUrl }] });
			return stream;
		},
	};
	registry.registerProvider(guard);
	const options = {
		modelRegistry: registry,
		ensureRunning: () => ({ ok: true, managed: false }),
		stats: () => ({ summary: { compression: { total_tokens_removed: 100, avg_compression_pct: 50 } } }),
	};
	let session = createHarness(options);
	const checkGuard = async () => {
		assert.equal(registry.getRegisteredNativeProvider(model.provider), guard);
		if (!unbound) assert.equal(registry.getRegisteredProviderConfig("openai"), undefined);
		const reply = await registry.complete(registry.find(model.provider, model.id), { messages: [] });
		assert.equal(reply.content[0]?.text, model.baseUrl, reply.errorMessage);
	};
	await checkGuard();
	for (const action of ["wrap", "status"]) {
		await session.commands.get("headroom").handler(action, session.ctx);
		await checkGuard();
		const message = session.notifications.at(-1).message;
		assert.match(message, /Routed providers: anthropic$/m);
		assert.doesNotMatch(message, /Tokens removed|Average compression/);
		assert.equal(session.footerEvents.at(-1).data.status, "bypassed");
		assert.match(message, /openai-codex.*guarded direct SSE.*bypass/i);
	}
	for (const reason of ["reload", "new", "exit"]) {
		const permitted = unbound ? ["openai", "anthropic"] : ["anthropic"];
		assert.deepEqual(session.registered.map(({ provider }) => provider), permitted);
		if (reason === "exit") await session.commands.get("headroom").handler("stop", session.ctx);
		await session.events.get("session_shutdown")({ reason }, session.ctx);
		assert.deepEqual(session.unregistered, permitted);
		await checkGuard();
		if (reason === "exit") break;
		unbound = reason === "new";
		session = createHarness({ ...options, runtime: session.runtime });
		await session.events.get("session_start")({ reason }, session.ctx);
		await checkGuard();
	}
});

test("/headroom description advertises binary override option", () => {
	const { commands } = createHarness();
	assert.match(commands.get("headroom").description, /--bin <headroom>/);
});

test("session_start auto-starts Headroom in TUI when globally enabled", async () => {
	const { events, registered, selectedModels, notifications, footerEvents, ctx } = createHarness({ globalSettings: { headroom: { enabled: true } } });

	await events.get("session_start")({}, ctx);

	assert.deepEqual(registered.map((entry) => entry.provider), ["openai-codex", "openai", "anthropic"]);
	assert.deepEqual(selectedModels, [ctx.model]);
	assert.deepEqual(notifications, []);
	assert.equal(footerEvents.length, 1);
	assert.equal(footerEvents[0].channel, HEADROOM_FOOTER_STATE_EVENT);
	assert.equal(footerEvents[0].data.status, "working");
});

test("auto-start warns when a reused proxy cannot confirm bash exclusion", async () => {
	for (const health of [{ config: { exclude_tools: ["read"] } }, {}, { config: { exclude_tools: ["bash"] } }]) {
		const { events, ctx, notifications } = createHarness({
			globalSettings: { headroom: { enabled: true } },
			ensureRunning: () => ({ ok: true, managed: false }),
			health: () => health,
		});
		await events.get("session_start")({}, ctx);
		assert.equal(notifications.some(({ level, message }) => level === "warning" && message.includes("bash")), !health.config?.exclude_tools.includes("bash"));
	}
});

test("session_start preserves thinking when reselecting the current model", async () => {
	const { events, selectedThinkingLevels, ctx } = createHarness({
		thinkingLevel: "xhigh",
		globalSettings: { headroom: { enabled: true } },
	});

	await events.get("session_start")({}, ctx);

	assert.deepEqual(selectedThinkingLevels, ["xhigh"]);
});

test("session_start does not auto-start Headroom without global opt-in", async () => {
	const { events, registered, notifications, footerEvents, ctx } = createHarness();

	await events.get("session_start")({}, ctx);

	assert.deepEqual(registered, []);
	assert.deepEqual(notifications, []);
	assert.deepEqual(footerEvents, []);
});

test("session_start does not auto-start Headroom without UI", async () => {
	const { events, registered, notifications, ctx } = createHarness({ mode: "print", hasUI: false, globalSettings: { headroom: { enabled: true } } });

	await events.get("session_start")({}, ctx);

	assert.deepEqual(registered, []);
	assert.deepEqual(notifications, []);
});

test("session_start does not auto-start Headroom in RPC mode", async () => {
	const { events, registered, notifications, ctx } = createHarness({ mode: "rpc", globalSettings: { headroom: { enabled: true } } });

	await events.get("session_start")({}, ctx);

	assert.deepEqual(registered, []);
	assert.deepEqual(notifications, []);
});

test("session_start settings read failure is silent", async () => {
	const { events, registered, notifications, footerEvents, ctx } = createHarness({
		readGlobalSettings: async () => { throw Object.assign(new Error("permission denied"), { code: "EACCES" }); },
	});

	await events.get("session_start")({}, ctx);

	assert.deepEqual(registered, []);
	assert.deepEqual(notifications, []);
	assert.deepEqual(footerEvents, []);
});

test("session_start settings JSON parse failure is silent without confirmed opt-in", async () => {
	const { events, registered, notifications, footerEvents, ctx } = createHarness({
		readGlobalSettings: async () => { throw new SyntaxError("Unexpected token"); },
	});

	await events.get("session_start")({}, ctx);

	assert.deepEqual(registered, []);
	assert.deepEqual(notifications, []);
	assert.deepEqual(footerEvents, []);
});

test("session_start opted-in missing binary shows simple error and footer state", async () => {
	const missingBinary = new Error("spawn headroom ENOENT");
	missingBinary.code = "ENOENT";
	const { events, registered, notifications, footerEvents, statuses, ctx } = createHarness({
		globalSettings: { headroom: { enabled: true } },
		ensureRunning: async () => ({ ok: false, error: missingBinary }),
	});

	await events.get("session_start")({}, ctx);

	assert.deepEqual(registered, []);
	assert.equal(notifications.length, 1);
	assert.equal(notifications[0].level, "error");
	assert.match(notifications[0].message, /Headroom is enabled but the `headroom` binary was not found/);
	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "error" } },
	]);
	assert.deepEqual(statuses.at(-1), { key: "headroom", value: "❌ Headroom error" });
});

test("session_start opted-in invalid Headroom env shows error state", async () => {
	const previousPort = process.env.HEADROOM_PORT;
	process.env.HEADROOM_PORT = "not-a-port";
	try {
		const { events, registered, notifications, footerEvents, statuses, ctx } = createHarness({ globalSettings: { headroom: { enabled: true } } });

		await events.get("session_start")({}, ctx);

		assert.deepEqual(registered, []);
		assert.equal(notifications.length, 1);
		assert.equal(notifications[0].level, "error");
		assert.match(notifications[0].message, /Headroom is enabled but startup options are invalid/);
		assert.deepEqual(footerEvents, [
			{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "error" } },
		]);
		assert.deepEqual(statuses.at(-1), { key: "headroom", value: "❌ Headroom error" });
	} finally {
		if (previousPort === undefined) delete process.env.HEADROOM_PORT;
		else process.env.HEADROOM_PORT = previousPort;
	}
});

test("/headroom stop before wrap is a no-op and stop after wrap unregisters providers", async () => {
	const { commands, registered, unregistered, selectedModels, notifications, proxies, ctx } = createHarness();
	const handler = commands.get("headroom").handler;

	await handler("stop", ctx);
	assert.deepEqual(unregistered, []);
	assert.deepEqual(notifications, []);

	await handler("wrap --port 9999 --mode cache --bin /opt/headroom", ctx);
	assert.deepEqual(registered.map((entry) => entry.provider), ["openai-codex", "openai", "anthropic"]);
	assert.deepEqual(registered.map((entry) => entry.config.baseUrl), [
		"http://127.0.0.1:9999/v1",
		"http://127.0.0.1:9999/v1",
		"http://127.0.0.1:9999",
	]);
	assert.deepEqual(selectedModels, [ctx.model]);
	assert.equal(proxies[0].options.binary, "/opt/headroom");

	await handler("stop", ctx);
	assert.deepEqual(unregistered, ["openai-codex", "openai", "anthropic"]);
	assert.equal(proxies[0].stopped, true);
	assert.deepEqual(selectedModels, [ctx.model, ctx.model]);
	assert.match(notifications.at(-1).message, /Headroom disabled/);
});

test("/headroom wrap shows working indicator before waiting for idle", async () => {
	const { commands, calls, notifications, ctx } = createHarness();

	await commands.get("headroom").handler("wrap", ctx);

	assert.equal(calls[0], "setStatus:⏳ Headroom starting...");
	assert.equal(calls[1], "setWorkingMessage:Starting Headroom proxy...");
	assert.equal(calls[2], "setWorkingVisible:true");
	assert.equal(calls[3], "waitForIdle");
	assert.match(notifications[0].message, /Starting Headroom proxy/);
	assert.equal(calls.at(-2), "setWorkingMessage:");
	assert.equal(calls.at(-1), "setWorkingVisible:false");
});

test("/headroom wrap shows proxy startup progress in status UI", async () => {
	const { commands, statuses, calls, ctx } = createHarness({
		ensureRunning: async (_proxy, onStatus) => {
			onStatus("Waiting for Headroom proxy... 12s elapsed");
			return { ok: true, managed: true };
		},
	});

	await commands.get("headroom").handler("wrap", ctx);

	assert.ok(statuses.some((status) => status.value === "⏳ Waiting for Headroom proxy... 12s elapsed"));
	assert.ok(calls.some((call) => call === "setWorkingMessage:Waiting for Headroom proxy... 12s elapsed"));
});

test("/headroom wrap and stop publish footer state events", async () => {
	const { commands, footerEvents, ctx } = createHarness();

	await commands.get("headroom").handler("wrap", ctx);
	await commands.get("headroom").handler("stop", ctx);

	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: undefined, compressionPercent: undefined } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "not_started" } },
	]);
});

test("/headroom refreshes footer savings after each turn", async () => {
	const stats = [
		{ tokens: { input: 10_000, saved: 2_000 }, summary: { compression: { total_tokens_removed: 2_000, avg_compression_pct: 50 } } },
		{ tokens: { input: 10_800, saved: 2_200 }, summary: { compression: { total_tokens_removed: 2_200, avg_compression_pct: 5 } } },
	];
	const { commands, events, footerEvents, ctx } = createHarness({ stats: async () => stats.shift() ?? stats.at(-1) });

	await commands.get("headroom").handler("wrap", ctx);
	await events.get("turn_end")({}, ctx);

	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 200, compressionPercent: 20 } },
	]);
});

test("/headroom status refreshes enabled footer savings", async () => {
	const stats = [
		{ tokens: { input: 10_000, saved: 2_000 }, summary: { compression: { total_tokens_removed: 2_000, avg_compression_pct: 50 } } },
		{ tokens: { input: 10_900, saved: 2_100 }, summary: { compression: { total_tokens_removed: 2_100, avg_compression_pct: 5 } } },
	];
	const { commands, footerEvents, ctx } = createHarness({ stats: async () => stats.shift() ?? stats.at(-1) });

	await commands.get("headroom").handler("wrap", ctx);
	await commands.get("headroom").handler("status", ctx);

	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 100, compressionPercent: 10 } },
	]);
});

test("/headroom resets footer savings baseline after proxy counters reset", async () => {
	const stats = [
		{ tokens: { input: 10_000, saved: 2_000 } },
		{ tokens: { input: 10_900, saved: 2_100 } },
		{ tokens: { input: 100, saved: 10 } },
		{ tokens: { input: 190, saved: 20 } },
	];
	const { commands, events, footerEvents, ctx } = createHarness({ stats: async () => stats.shift() ?? stats.at(-1) });

	await commands.get("headroom").handler("wrap", ctx);
	await events.get("turn_end")({}, ctx);
	await events.get("turn_end")({}, ctx);
	await events.get("turn_end")({}, ctx);

	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 100, compressionPercent: 10 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 10, compressionPercent: 10 } },
	]);
});

test("/headroom status resets footer savings baseline after proxy counters reset", async () => {
	const stats = [
		{ tokens: { input: 10_000, saved: 2_000 } },
		{ tokens: { input: 10_900, saved: 2_100 } },
		{ tokens: { input: 100, saved: 10 } },
		{ tokens: { input: 190, saved: 20 } },
	];
	const { commands, footerEvents, ctx } = createHarness({ stats: async () => stats.shift() ?? stats.at(-1) });

	await commands.get("headroom").handler("wrap", ctx);
	await commands.get("headroom").handler("status", ctx);
	await commands.get("headroom").handler("status", ctx);
	await commands.get("headroom").handler("status", ctx);

	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 100, compressionPercent: 10 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 10, compressionPercent: 10 } },
	]);
});

test("turn_end stats refresh preserves error footer status", async () => {
	let offline = false;
	const { commands, events, footerEvents, ctx } = createHarness({
		health: async () => {
			if (offline) throw new Error("offline");
			return { status: "healthy" };
		},
		stats: async () => {
			if (offline) throw new Error("offline");
			return { tokens: { input: 0, saved: 0 }, summary: { compression: { total_tokens_removed: 0, avg_compression_pct: 0 } } };
		},
	});

	await commands.get("headroom").handler("wrap", ctx);
	offline = true;
	await commands.get("headroom").handler("status", ctx);
	await events.get("turn_end")({}, ctx);

	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "error" } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "error" } },
	]);
});

test("model selection updates routing both ways and invalidates outstanding stats", async () => {
	const delayed = Promise.withResolvers();
	let delay = false;
	const { commands, events, ctx, statuses, footerEvents, notifications } = createHarness({
		stats: () => delay ? delayed.promise : {},
	});
	ctx.modelRegistry.getRegisteredNativeProvider = (name) => name === "openai-codex" ? { mypacHeadroomAllows: () => true } : undefined;
	const anthropic = { provider: "anthropic", id: "test" };
	const codex = ctx.model;
	ctx.model = anthropic;
	const handler = commands.get("headroom").handler;
	await handler("wrap", ctx);
	delay = true;
	const turn = events.get("turn_end")({}, { ...ctx });
	const status = handler("status", { ...ctx });
	ctx.model = codex;
	await events.get("model_select")({ model: codex }, ctx);
	assert.match(statuses.at(-1).value, /bypassed/);
	assert.deepEqual(footerEvents.at(-1).data, { status: "bypassed" });
	delay = false;
	delayed.resolve({ tokens: { input: 100, saved: 50 } });
	await Promise.all([turn, status]);
	assert.equal(footerEvents.at(-1).data.status, "bypassed");
	await handler("status", ctx);
	assert.match(notifications.at(-1).message, /Headroom: bypassed/);
	ctx.model = anthropic;
	await events.get("model_select")({ model: anthropic }, ctx);
	assert.equal(statuses.at(-1).value, "✓ Headroom");
	assert.equal(footerEvents.at(-1).data.status, "working");
});

test("failed reselection stays pending through status, turns and older stats until model_select", async () => {
	const delayed = Promise.withResolvers();
	const options = { setModelResult: true, stats: () => ({}) };
	const { commands, events, ctx, statuses, notifications, footerEvents } = createHarness(options);
	const handler = commands.get("headroom").handler;
	await handler("wrap", ctx);
	options.stats = () => delayed.promise;
	const turn = events.get("turn_end")({}, ctx);
	const status = handler("status", ctx);
	options.setModelResult = false;
	options.stats = () => ({ summary: { compression: { total_tokens_removed: 100 } } });
	await handler("wrap", ctx);
	assert.match(statuses.at(-1).value, /pending/);
	assert.match(notifications.at(-1).message, /pending/i);
	assert.deepEqual(footerEvents.at(-1).data, { status: "routing_pending" });
	delayed.resolve({});
	await Promise.all([turn, status]);
	assert.equal(footerEvents.at(-1).data.status, "routing_pending");
	await handler("status", ctx);
	assert.match(notifications.at(-1).message, /pending/i);
	assert.doesNotMatch(notifications.at(-1).message, /enabled|Tokens removed|Routed providers/);
	await events.get("turn_end")({}, ctx);
	assert.deepEqual(footerEvents.at(-1).data, { status: "routing_pending" });
	await events.get("model_select")({ model: ctx.model }, ctx);
	assert.equal(statuses.at(-1).value, "✓ Headroom");
	assert.equal(footerEvents.at(-1).data.status, "working");
});

test("in-flight turn_end stats refresh does not publish after stop", async () => {
	let statsCalls = 0;
	let resolveTurnStats;
	const turnStats = new Promise((resolve) => {
		resolveTurnStats = resolve;
	});
	const { commands, events, footerEvents, ctx } = createHarness({
		stats: async () => {
			statsCalls++;
			if (statsCalls === 1) return { tokens: { input: 0, saved: 0 }, summary: { compression: { total_tokens_removed: 0, avg_compression_pct: 0 } } };
			return turnStats;
		},
	});

	await commands.get("headroom").handler("wrap", ctx);
	const turnEnd = events.get("turn_end")({}, ctx);
	assert.equal(statsCalls, 2);
	await commands.get("headroom").handler("stop", ctx);
	resolveTurnStats({ tokens: { input: 1_000, saved: 200 }, summary: { compression: { total_tokens_removed: 200, avg_compression_pct: 17.6 } } });
	await turnEnd;

	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "not_started" } },
	]);
});

test("/headroom wrap failure detects missing binary through error code", async () => {
	const error = new Error("spawn failed");
	error.code = "ENOENT";
	const { commands, notifications, ctx } = createHarness({
		ensureRunning: async () => ({ ok: false, error }),
	});

	await commands.get("headroom").handler("wrap --bin missing-headroom", ctx);

	assert.match(notifications.at(-1).message, /uv tool install/);
});

test("/headroom wrap failure with existing manager rolls back stale routing", async () => {
	let ensureCalls = 0;
	const { commands, unregistered, selectedModels, statuses, ctx } = createHarness({
		ensureRunning: async () => {
			ensureCalls++;
			return ensureCalls === 1 ? { ok: true, managed: true } : { ok: false, error: new Error("offline") };
		},
	});
	const handler = commands.get("headroom").handler;

	await handler("wrap", ctx);
	await handler("wrap", ctx);

	assert.deepEqual(unregistered, ["openai-codex", "openai", "anthropic"]);
	assert.deepEqual(selectedModels, [ctx.model, ctx.model]);
	assert.equal(statuses.at(-1).value, "❌ Headroom error");
});

test("/headroom wrap provider registration failure preserves existing runtime proxy", async () => {
	const { commands, runtime, proxies, notifications, ctx } = createHarness({
		registerProvider: (_provider, config) => {
			if (config.baseUrl.includes("8788")) throw new Error("register failed");
		},
	});
	const handler = commands.get("headroom").handler;

	await handler("wrap --port 8787", ctx);
	const previousProxy = runtime.activeProxy;
	await handler("wrap --port 8788", ctx);

	assert.equal(runtime.activeProxy, previousProxy);
	assert.equal(proxies[0].stopped, false);
	assert.equal(proxies[1].stopped, true);
	assert.ok(notifications.some((notification) => /Failed to register Headroom routing/.test(notification.message)));
});

test("auto-start failure leaves a newly installed guard alone during partial cleanup", async () => {
	let guard;
	const { ctx, events, unregistered, runtime } = createHarness({
		globalSettings: { headroom: { enabled: true } },
		registerProvider(name) {
			if (name === "anthropic") {
				guard = { mypacHeadroomAllows: () => false };
				throw new Error("failed after guard takeover");
			}
		},
	});
	ctx.modelRegistry.getRegisteredNativeProvider = (name) => name === "openai-codex" ? guard : undefined;
	await events.get("session_start")({}, ctx);
	assert.equal(runtime.isEnabled, false);
	assert.deepEqual(unregistered, ["openai"]);
});

test("rollback rechecks a guard takeover and cleanup leaves later replacements intact", async () => {
	let guard;
	const { commands, ctx, registered, unregistered, runtime } = createHarness({
		registerProvider(name, config) {
			if (name === "openai" && config.baseUrl.includes("8788")) {
				guard = { mypacHeadroomAllows: (provider) => provider !== "openai" };
				throw new Error("failed after guard takeover");
			}
		},
	});
	ctx.modelRegistry.getRegisteredNativeProvider = (name) => name === "openai-codex" ? guard : undefined;
	const handler = commands.get("headroom").handler;
	await handler("wrap --port 8787", ctx);
	registered.length = 0;
	await handler("wrap --port 8788", ctx);
	assert.equal(runtime.activeOptions.port, 8787);
	assert.deepEqual(registered.map(({ provider }) => provider), ["openai-codex", "anthropic"]);
	assert.equal(registered.at(-1).config.baseUrl, "http://127.0.0.1:8787");
	assert.deepEqual(unregistered, ["openai"]);

	const replacement = { baseUrl: "https://other.invalid" };
	ctx.modelRegistry.registerProvider("anthropic", replacement);
	await handler("stop", ctx);
	assert.equal(ctx.modelRegistry.getRegisteredProviderConfig("anthropic"), replacement);
	assert.deepEqual(unregistered, ["openai"]);
});

test("/headroom wrap partial registration cleans up only successful overrides", async () => {
	const { commands, events, unregistered, ctx } = createHarness({
		registerProvider: (name) => {
			if (name === "openai") throw new Error("register failed");
		},
	});

	await commands.get("headroom").handler("wrap", ctx);
	await events.get("session_shutdown")({ reason: "exit" }, ctx);

	assert.deepEqual(unregistered, ["openai-codex"]);
});

test("/headroom wrap provider registration failure reports even when rollback routing fails", async () => {
	const { commands, notifications, ctx } = createHarness({
		registerProvider: (name) => {
			if (name === "openai") throw new Error("register failed");
		},
		unregisterProvider: () => {
			throw new Error("unregister failed");
		},
	});

	await assert.doesNotReject(() => commands.get("headroom").handler("wrap", ctx));

	assert.ok(notifications.some((notification) => /Failed to register Headroom routing/.test(notification.message)));
	assert.ok(notifications.some((notification) => /Failed to restore Headroom routing/.test(notification.message)));
});

test("session_start provider restore failure is reported", async () => {
	let failRestore = false;
	const { commands, events, notifications, statuses, ctx } = createHarness({
		registerProvider: () => {
			if (failRestore) throw new Error("restore failed");
		},
	});

	await commands.get("headroom").handler("wrap", ctx);
	failRestore = true;
	await assert.doesNotReject(() => events.get("session_start")({}, ctx));

	assert.ok(notifications.some((notification) => /Failed to restore Headroom routing/.test(notification.message)));
	assert.ok(statuses.some((status) => status.value === "❌ Headroom error"));
});

test("/headroom wrap rejects same-port mode changes while enabled", async () => {
	const { commands, runtime, proxies, notifications, ctx } = createHarness();
	const handler = commands.get("headroom").handler;

	await handler("wrap --port 8787 --mode token", ctx);
	const previousProxy = runtime.activeProxy;
	await handler("wrap --port 8787 --mode cache", ctx);

	assert.equal(runtime.activeProxy, previousProxy);
	assert.equal(proxies.length, 1);
	assert.match(notifications.at(-1).message, /run `\/headroom stop` first/);
});

test("/headroom wrap notes when current provider is not routed", async () => {
	const { commands, notifications, ctx } = createHarness();
	ctx.model = { provider: "local", id: "dev-model" };

	await commands.get("headroom").handler("wrap", ctx);

	assert.ok(notifications.some((notification) => /Current provider is local/.test(notification.message)));
});

test("session shutdown cleans up only after Headroom registered providers", async () => {
	const { commands, events, unregistered, proxies, ctx } = createHarness();
	const shutdown = events.get("session_shutdown");

	await shutdown({}, ctx);
	assert.deepEqual(unregistered, []);

	await commands.get("headroom").handler("wrap", ctx);
	await shutdown({}, ctx);
	assert.deepEqual(unregistered, ["openai-codex", "openai", "anthropic"]);
	assert.equal(proxies[0].stopped, true);
});

test("session handoff preserves active Headroom runtime and re-registers providers", async () => {
	const first = createHarness();
	const handler = first.commands.get("headroom").handler;

	await handler("wrap --port 9999", first.ctx);
	await first.events.get("session_shutdown")({ reason: "new" }, first.ctx);

	assert.deepEqual(first.unregistered, ["openai-codex", "openai", "anthropic"]);
	assert.equal(first.proxies[0].stopped, false);

	const second = createHarness({ runtime: first.runtime });
	await second.events.get("session_start")({ reason: "new", previousSessionFile: "old.jsonl" }, second.ctx);

	assert.deepEqual(second.registered.map((entry) => entry.provider), ["openai-codex", "openai", "anthropic"]);
	assert.deepEqual(second.registered.map((entry) => entry.config.baseUrl), [
		"http://127.0.0.1:9999/v1",
		"http://127.0.0.1:9999/v1",
		"http://127.0.0.1:9999",
	]);
	assert.deepEqual(second.selectedModels, [second.ctx.model]);
	assert.equal(second.statuses.at(-1).value, "✓ Headroom");
});

test("session handoff resets footer savings baseline while preserving runtime", async () => {
	const stats = [
		{ tokens: { input: 10_000, saved: 2_000 } },
		{ tokens: { input: 10_800, saved: 2_200 } },
		{ tokens: { input: 11_000, saved: 2_300 } },
		{ tokens: { input: 11_100, saved: 2_325 } },
	];
	const { commands, events, footerEvents, proxies, ctx } = createHarness({ stats: async () => stats.shift() ?? stats.at(-1) });

	await commands.get("headroom").handler("wrap --port 9999", ctx);
	await events.get("turn_end")({}, ctx);
	await events.get("session_shutdown")({ reason: "new" }, ctx);
	await events.get("session_start")({ reason: "new", previousSessionFile: "old.jsonl" }, ctx);
	await events.get("turn_end")({}, ctx);

	assert.equal(proxies[0].stopped, false);
	assert.deepEqual(footerEvents, [
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 200, compressionPercent: 20 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "not_started" } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 0, compressionPercent: 0 } },
		{ channel: HEADROOM_FOOTER_STATE_EVENT, data: { status: "working", tokensSaved: 25, compressionPercent: 20 } },
	]);
});

test("reload preserves active Headroom runtime and re-registers providers", async () => {
	const first = createHarness();
	const handler = first.commands.get("headroom").handler;

	await handler("wrap --port 9999", first.ctx);
	await first.events.get("session_shutdown")({ reason: "reload" }, first.ctx);

	assert.deepEqual(first.unregistered, ["openai-codex", "openai", "anthropic"]);
	assert.equal(first.proxies[0].stopped, false);

	const second = createHarness({ runtime: first.runtime });
	await second.events.get("session_start")({ reason: "reload" }, second.ctx);

	assert.deepEqual(second.registered.map((entry) => entry.provider), ["openai-codex", "openai", "anthropic"]);
	assert.deepEqual(second.registered.map((entry) => entry.config.baseUrl), [
		"http://127.0.0.1:9999/v1",
		"http://127.0.0.1:9999/v1",
		"http://127.0.0.1:9999",
	]);
	assert.deepEqual(second.selectedModels, [second.ctx.model]);
	assert.equal(second.statuses.at(-1).value, "✓ Headroom");
});
