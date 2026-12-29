import assert from "node:assert/strict";
import test from "node:test";
import { controller } from "./controller.ts";

function fixture() {
	const events = [];
	let definition, job, disabled = false;
	const host = {
		builtins: [],
		current: async () => true,
		alive: () => false,
		locked: (fn) => fn(),
		disabled: async () => disabled,
		setDisabled: async value => { events.push(value ? "disable" : "enable"); disabled = value; },
		read: async () => definition,
		resolve: async binary => binary ?? "/bin/headroom",
		publish: async (config, previous) => {
			assert.deepEqual(previous, definition);
			if (previous) events.push("replace");
			return definition = { ...config, version: "0.46.0", id: "test" };
		},
		remove: async () => { events.push("remove"); definition = undefined; },
		job: async () => job && { ...job },
		bootstrap: async () => { events.push("bootstrap"); job = { pid: 42, runs: 1 }; },
		bootout: async () => { events.push("bootout"); job = undefined; },
		listener: async () => job?.pid,
		process: async () => "start",
		health: async () => ({ service: "headroom-proxy", status: "healthy", ready: true, version: definition.version,
			config: { pid: 42, optimize: true, mode: definition.mode, exclude_tools: definition.exclusions } }),
	};
	return { host, events, service: controller(host, 5), restart: () => job.runs++ };
}

test("reconciles bootstrap error, inherits settings, rejects conflicts and detects restart", async () => {
	const { host, service, events, restart } = fixture();
	const start = host.bootstrap;
	host.bootstrap = async () => { await start(); throw Error("bootstrap 5"); };
	const endpoint = await service.ensure({ port: 4321, mode: "cache", exclusions: ["extra"] });
	assert.equal(endpoint.url, "http://127.0.0.1:4321");
	assert.deepEqual(await service.ensure(), endpoint);
	assert.deepEqual(await service.ensure({ exclusions: ["bash", "extra", "extra"] }), endpoint);
	for (const options of [{port: 4322}, {mode: "token"}, {binary: "/other"}, {exclusions: []}]) {
		await assert.rejects(service.ensure(options), /stop --shared/);
	}
	restart();
	assert.notEqual((await service.inspect()).generation, endpoint.generation);
	assert.deepEqual(events, ["bootstrap"]);
});

test("only explicit wrap restores after shared stop; replace and remove while disabled", async () => {
	const { service, events } = fixture();
	await service.ensure();
	await service.stop();
	await assert.rejects(service.ensure(), /disabled/);
	assert.equal((await service.wrap({port: 4321})).url, "http://127.0.0.1:4321");
	await service.stop();
	await service.remove();
	assert.deepEqual(events, ["bootstrap", "disable", "bootout", "replace", "enable", "bootstrap", "disable", "bootout", "remove"]);
});

test("failed bootstrap and unready first start release their definition", async () => {
	for (const loaded of [false, true]) {
		const { service, host, events } = fixture();
		if (!loaded) host.bootstrap = async () => { throw Error("bootstrap 5"); };
		host.health = async () => ({ready: false});
		await assert.rejects(service.ensure(), loaded ? /timed out/ : /bootstrap 5/);
		assert.deepEqual(events, loaded ? ["bootstrap", "bootout", "remove"] : ["remove"]);
		assert.equal(await service.inspect(), undefined);
	}
});

test("do not adopt or stop impostors, stale endpoints or mismatched health", async () => {
	const { service, host, events, restart } = fixture();
	await service.ensure();
	const healthy = host.health;
	for (const patch of [{version: "other"}, {service: "other"}, {config: {pid: 7}}, {config: {mode: "cache"}}, {config: {exclude_tools: []}}]) {
		host.health = async () => {
			const data = await healthy();
			return {...data, ...patch, config: {...data.config, ...patch.config}};
		};
		await assert.rejects(service.inspect(), /identity/);
	}
	host.health = async () => { restart(); return healthy(); };
	await assert.rejects(service.inspect(), /changed/);
	host.listener = async () => 99;
	await assert.rejects(service.ensure(), /Unrelated/);
	host.job = async () => { throw Error("foreign job"); };
	await assert.rejects(service.stop(), /foreign job/);
	assert.deepEqual(events, ["bootstrap"]);
});

test("disablement uncertainty prevents mutation; incomplete stop blocks restoration", async () => {
	const { service, host, events } = fixture();
	await service.ensure();
	const disabled = host.disabled;
	host.disabled = async () => { throw Error("GUI unavailable"); };
	await assert.rejects(service.wrap(), /unavailable/);
	await assert.rejects(service.stop(), /unavailable/);
	host.disabled = disabled;
	host.bootout = async () => {};
	await assert.rejects(service.stop(), /disabled but unload incomplete/);
	await assert.rejects(service.wrap(), /still loaded/);
	await assert.rejects(service.remove(), /stop --shared/);
	assert.deepEqual(events, ["bootstrap", "disable"]);
});

test("failed restoration re-disables before rollback; automatic start stays blocked", async () => {
	const { service, host, events } = fixture();
	await service.stop();
	host.health = async () => ({ready: true});
	await assert.rejects(service.wrap(), /identity/);
	await assert.rejects(service.ensure(), /disabled/);
	assert.deepEqual(events, ["disable", "enable", "bootstrap", "disable", "bootout", "remove"]);
});
