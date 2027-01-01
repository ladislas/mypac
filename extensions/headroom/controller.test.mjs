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
		publish: async (config, previous) => host.writeDefinition({ ...config, version: "0.47.0", id: String(events.length) }, previous),
		writeDefinition: async (next, previous) => {
			assert.deepEqual(previous, definition);
			if (previous) events.push("replace");
			return definition = next;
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

test("only shared restart follows mise across path changes and in-place upgrades", async () => {
	const { service, host } = fixture();
	const versions = new Map([["/old", "1"]]);
	let current = "/old";
	host.resolve = async () => current;
	host.publish = (settings, previous) => {
		const version = versions.get(settings.binary);
		assert.ok(version, `missing executable: ${settings.binary}`);
		return host.writeDefinition({ ...settings, version, id: version }, previous);
	};
	const original = await service.wrap({ port: 4321, mode: "cache", exclusions: ["extra"] });
	for (const [path, version] of [["/new", "2"], ["/latest", "3"], ["/latest", "4"]]) {
		current = path;
		if (version === "2") {
			assert.deepEqual(await service.ensure(), original);
			assert.deepEqual(await service.wrap(), original);
			assert.deepEqual(await service.inspect(), original);
		}
		await service.stop();
		if (version === "3") versions.delete("/new");
		versions.set(path, version);
		const endpoint = await controller(host).wrap();
		const saved = await host.read();
		assert.equal(saved.binary, path);
		assert.equal(endpoint.version, version);
		assert.equal(saved.port, 4321);
		assert.equal(saved.mode, "cache");
		assert.deepEqual(saved.exclusions, ["bash", "extra"]);
	}
});

test("failed mise lookup leaves the stopped definition disabled without stale fallback", async () => {
	const { service, host, events } = fixture();
	await service.wrap();
	const previous = await host.read();
	host.resolve = async () => { throw Error("mise unavailable"); };
	await service.wrap();
	await service.stop();
	await assert.rejects(service.wrap(), /install\.sh.*mise unavailable/);
	assert.deepEqual(await host.read(), previous);
	assert.equal(await host.disabled(), true);
	assert.deepEqual(events, ["bootstrap", "disable", "bootout"]);
});

test("an absolute path stays pinned even when it matched mise at installation", async () => {
	const { service, host } = fixture();
	await service.wrap({ binary: "/bin/headroom" });
	await service.stop();
	host.resolve = async () => "/new";
	await controller(host).wrap();
	assert.equal((await host.read()).binary, "/bin/headroom");
	await service.stop();
	await service.wrap({ binary: "headroom" });
	assert.equal((await host.read()).binary, "/new");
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

test("failed explicit restart retains the last successful settings for an unspecified retry", async () => {
	for (const options of [undefined, { port: 4321, mode: "token", binary: "/new", exclusions: [] }]) {
		const { service, host } = fixture();
		const healthy = host.health;
		await service.ensure({ port: 9876, mode: "cache", binary: "/original", exclusions: ["extra"] });
		const previous = await host.read();
		await service.stop();
		host.health = async () => ({ ready: true });
		await assert.rejects(service.wrap(options), /identity/);
		await assert.rejects(service.ensure(), /disabled/);
		assert.equal(await host.job(), undefined);
		assert.deepEqual(await host.read(), previous);
		host.health = healthy;
		assert.equal((await service.wrap()).url, "http://127.0.0.1:9876");
		await service.ensure({ mode: "cache", binary: "/original", exclusions: ["extra"] });
	}
});

test("rollback does not restore a stale executable or overwrite a foreign definition", async () => {
	for (const foreign of [false, true]) {
		const { service, host } = fixture();
		await service.ensure();
		await service.stop();
		host.current = async () => foreign;
		host.health = async () => {
			if (foreign) await host.writeDefinition({ id: "foreign" }, await host.read());
			return { ready: true };
		};
		await assert.rejects(service.wrap({ binary: "/new" }), /rollback incomplete/);
		assert.deepEqual(await host.read(), foreign ? { id: "foreign" } : undefined);
		await assert.rejects(service.ensure(), /disabled/);
	}
});

test("failed first explicit installation re-disables before rollback; automatic start stays blocked", async () => {
	const { service, host, events } = fixture();
	await service.stop();
	host.health = async () => ({ready: true});
	await assert.rejects(service.wrap(), /identity/);
	await assert.rejects(service.ensure(), /disabled/);
	assert.deepEqual(events, ["disable", "enable", "bootstrap", "disable", "bootout", "remove"]);
});
