import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { controller } from "./controller.ts";
import { launchAgent, parseDisabled } from "./launch-agent.ts";
import { probeRequest } from "./probe-connection.mjs";

test("disablement requires complete, unambiguous native output", () => {
	const parse = body => parseDisabled(`\n\tdisabled services = {\n${body}\n\t}`, "test.job");
	assert.equal(parse('"test.job" => disabled'), true);
	assert.equal(parse('"test.job" => enabled'), false);
	assert.equal(parse('"testXjob" => disabled'), false);
	assert.throws(() => parse('"test.job" => unknown'));
	assert.throws(() => parse('"test.job" => enabled\n"test.job" => disabled'));
	assert.throws(() => parseDisabled("", "test.job"));
});

async function probeConnection(approved, client) {
	const response = await probeRequest(approved, client.inspect, "/health", {
		method: "GET", headers: { authorization: "Bearer synthetic", "chatgpt-account-id": "fixture" },
	});
	assert.equal((await response.json()).config.pid, approved.pid);
}

// Opt-in only. Never write persistent overrides in the developer's GUI domain.
test("disposable macOS LaunchAgent: races, conflict, crash and recovery", {
	skip: process.platform !== "darwin" || process.env.PAC_HEADROOM_PROBE !== "1",
}, async () => {
	const label = `local.pac.headroom.probe.${randomUUID()}`;
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pac headroom ")));
	const host = launchAgent(label, dir);
	const server = createServer();
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	try {
		await assert.rejects(controller(host).ensure({ port }), /Port already in use/);
		assert.ok(server.listening);
		await new Promise(resolve => server.close(resolve));
		const binary = join(dir, "broken");
		await writeFile(binary, '#!/bin/sh\nif [ "$1" = --version ]; then echo "headroom, version 0.47.0"; else exit 1; fi\n', {mode: 0o700});
		await assert.rejects(controller(host, 1000).ensure({ port, binary }), /readiness timed out/);
		assert.equal(await host.read(), undefined);
		assert.equal(await host.job(), undefined);
		const client = controller(host);
		const worker = `
			import { controller } from "${new URL("./controller.ts", import.meta.url)}";
			import { launchAgent } from "${new URL("./launch-agent.ts", import.meta.url)}";
			const [label, dir, port] = process.argv.slice(1);
			const endpoint = await controller(launchAgent(label, dir)).ensure({ port: Number(port), exclusions: ["ExtraTool", "Read"] });
			console.log(JSON.stringify(endpoint));
		`;
		const results = await Promise.allSettled(Array.from({ length: 4 }, async () => {
			const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", worker, label, dir, String(port)], {
				env: { PATH: process.env.PATH }, timeout: 120000,
			});
			return JSON.parse(stdout);
		}));
		for (const result of results) if (result.status === "rejected") throw result.reason;
		const endpoint = results[0].value;
		for (const result of results) assert.deepEqual(result.value, endpoint);
		await assert.rejects(client.ensure({ mode: "cache" }), /stop --shared/);
		assert.deepEqual(await client.ensure({ exclusions: ["extratool", "bash"] }), endpoint);
		assert.deepEqual(await client.inspect(), endpoint);
		await probeConnection(endpoint, client);
		execFileSync("/bin/launchctl", ["kill", "SIGKILL", `gui/${process.getuid()}/${label}`]);
		await sleep(500);
		const recovered = await client.ensure();
		assert.notEqual(recovered.generation, endpoint.generation);
		assert.notEqual(recovered.pid, endpoint.pid);
		await assert.rejects(probeConnection(endpoint, client), /Unverified receiver/);
		await assert.rejects(probeConnection({ ...recovered, generation: endpoint.generation }, client), /Stale generation/);
		await probeConnection(recovered, client);

		// Real bootout, replacement, bootstrap and removal. Simulate only
		// the persistent override; no launchctl disable/enable on this login.
		let disabled = false;
		const simulatedOverrides = { ...host,
			disabled: async () => disabled,
			setDisabled: async value => { disabled = value; },
		};
		const lifecycle = controller(simulatedOverrides);
		await lifecycle.stop();
		// Even a cached positive inspection cannot authorize a new listener.
		let bytes = 0;
		const closed = Promise.withResolvers();
		server.once("connection", socket => {
			socket.on("data", chunk => { bytes += chunk.length; });
			socket.on("close", closed.resolve);
		});
		server.listen(port, "127.0.0.1");
		await once(server, "listening");
		await assert.rejects(probeConnection(recovered, { inspect: async () => recovered }), /Unverified receiver/);
		await closed.promise;
		assert.equal(bytes, 0);
		await new Promise(resolve => server.close(resolve));
		const previous = await host.read();
		await assert.rejects(controller(simulatedOverrides, 1000).wrap({ binary }), /readiness timed out/);
		assert.deepEqual(await host.read(), previous);
		await assert.rejects(lifecycle.ensure(), /disabled/);
		assert.notEqual((await lifecycle.wrap({ mode: "cache" })).generation, recovered.generation);
		await lifecycle.stop();
		// Load an actual legacy plist, then opt back into mise without a path.
		const saved = await host.read();
		const legacy = { ...saved, id: randomUUID() };
		delete legacy.binarySource;
		await host.writeDefinition(legacy, saved);
		const upgraded = join(dir, "upgraded");
		await copyFile(saved.binary, upgraded);
		simulatedOverrides.resolve = async () => upgraded;
		await lifecycle.wrap();
		assert.equal((await host.read()).binary, saved.binary);
		await lifecycle.stop();
		await lifecycle.wrap({ binary: "headroom" });
		assert.equal((await host.read()).binary, upgraded);
		await lifecycle.stop();
		simulatedOverrides.resolve = host.resolve;
		const restored = await lifecycle.wrap();
		assert.equal((await host.read()).binary, saved.binary);
		assert.equal(restored.version, saved.version);
		await lifecycle.stop();
		await lifecycle.remove();
		assert.equal(await host.read(), undefined);
	} finally {
		if (server.listening) server.close();
		const def = await host.read();
		if (await host.job(def)) await host.bootout();
		for (let i = 0; i < 100 && (await host.job(def) || await host.listener(port)); i++) await sleep(100);
		assert.equal(await host.job(def), undefined);
		assert.equal(await host.listener(port), undefined);
		await rm(dir, { recursive: true });
	}
});
