import test from "node:test";
import assert from "node:assert/strict";
import {
	buildProviderOverrides,
	formatStatus,
	getInstallGuidance,
	parseHeadroomArgs,
} from "./helpers.ts";


test("omitted managed settings inherit; explicit settings survive parsing", () => {
	assert.deepEqual(parseHeadroomArgs("wrap", {}), { action: "wrap" });
	assert.equal(parseHeadroomArgs("wrap", { HEADROOM_BIN: "/env" }).binary, "/env");
	assert.equal(parseHeadroomArgs("wrap --bin headroom", { HEADROOM_BIN: "/env" }).binary, "headroom");
	assert.deepEqual(parseHeadroomArgs('wrap --bin "/opt/my headroom" --port=9000', {
		HEADROOM_MODE: "cache", HEADROOM_BIN: "/env", HEADROOM_EXCLUDE_TOOLS: "read,foo",
	}), { action: "wrap", binary: "/opt/my headroom", port: 9000, mode: "cache", exclusions: ["read", "foo"] });
});

test("external requires an explicit port and never accepts service options", () => {
	const env = { HEADROOM_PORT: "9999", HEADROOM_MODE: "bad" };
	assert.deepEqual(parseHeadroomArgs("wrap --external -p 9000", env), { action: "wrap", external: true, port: 9000 });
	for (const cmd of ["wrap --external", "wrap --external -p 9000 --mode token", "status --shared", "wrap --shared", "stop --external", "stop --shared -p 9000"]) {
		assert.throws(() => parseHeadroomArgs(cmd, env));
	}
	assert.deepEqual(parseHeadroomArgs("stop --shared", env), { action: "stop", shared: true });
});

test("rejects invalid command options", () => {
	assert.throws(() => parseHeadroomArgs("wrap --mode fast", {}), /--mode/);
	assert.throws(() => parseHeadroomArgs("wrap --port 99999", {}), /--port/);
	assert.throws(() => parseHeadroomArgs("wat", {}), /Usage/);
});

test("rejects invalid env overrides", () => {
	assert.throws(() => parseHeadroomArgs("wrap", { HEADROOM_PORT: "not-a-port" }), /HEADROOM_PORT/);
	assert.throws(() => parseHeadroomArgs("wrap", { HEADROOM_MODE: "fast" }), /HEADROOM_MODE/);
});

test("status and stop ignore invalid env overrides", () => {
	for (const action of ["status", "stop"]) assert.deepEqual(parseHeadroomArgs(action, { HEADROOM_PORT: "bad" }), { action });
});

test("wrap CLI overrides recover from invalid env overrides", () => {
	assert.deepEqual(parseHeadroomArgs("wrap --port 9999 --mode cache", { HEADROOM_PORT: "not-a-port", HEADROOM_MODE: "fast" }), {
		action: "wrap",
		port: 9999,
		mode: "cache",
	});
	assert.throws(() => parseHeadroomArgs("wrap --port 9999", { HEADROOM_PORT: "not-a-port", HEADROOM_MODE: "fast" }), /HEADROOM_MODE/);
	assert.throws(() => parseHeadroomArgs("wrap --mode cache", { HEADROOM_PORT: "not-a-port", HEADROOM_MODE: "fast" }), /HEADROOM_PORT/);
});

test("builds provider overrides for supported Pi providers", () => {
	const options = { apiKey: "test", reasoning: "high", transport: "websocket" };
	const overrides = buildProviderOverrides(8787, "/fixture", (...args) => args);
	const [{ config }, ...others] = overrides;
	const model = { api: config.api };
	const context = { messages: [] };
	assert.deepEqual(config.streamSimple(model, context, options), [model, context, { ...options, transport: "sse" }]);
	assert.equal(options.transport, "websocket");
	assert.match(config.headers["x-headroom-project-id"], /^[a-f0-9]{64}$/);
	assert.equal(config.api, "openai-codex-responses");
	assert.equal(config.baseUrl, "http://127.0.0.1:8787/v1");
	assert.deepEqual(others, [
		{ provider: "openai", config: { baseUrl: "http://127.0.0.1:8787/v1" } },
		{ provider: "anthropic", config: { baseUrl: "http://127.0.0.1:8787" } },
	]);
});

test("install guidance uses the managed binary", () => {
	assert.match(getInstallGuidance(), /mise which headroom/);
});

test("formats status with health and stats summary", () => {
	const status = formatStatus({
		routing: "enabled",
		shared: "healthy", local: "managed",
		baseUrl: "http://127.0.0.1:8787",
		health: { status: "healthy", ready: true, version: "0.22.3" },
		stats: { summary: { api_requests: 2, compression: { total_tokens_removed: 1234, avg_compression_pct: 42 } } },
	});
	assert.match(status, /Headroom: enabled/);
	assert.match(status, /Service-wide/);
	assert.match(status, /Health: healthy/);
	assert.match(status, /Requests: 2/);
	assert.match(status, /Tokens removed: 1234/);
});
