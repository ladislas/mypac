import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { launchAgent, type Definition, type Settings } from "./launch-agent.ts";

// A snapshot for #613, NOT permission to send credentials. The guard must also
// bind the receiving connection to this generation before releasing headers.
export type Endpoint = Readonly<{ url: string; pid: number; generation: string; version: string }>;

const conflict = "Shared Headroom configuration differs. Run /headroom stop --shared then /headroom wrap with the desired settings.";

export function controller(host = launchAgent(), timeout = 60_000) {
	async function settings(options: Partial<Settings>, disabled: boolean, previous?: Definition): Promise<Settings> {
		const port = options.port ?? previous?.port ?? 8787;
		const mode = options.mode ?? previous?.mode ?? "token";
		if (!Number.isInteger(port) || port < 1 || port > 65535 || !["cache", "token"].includes(mode)) throw Error("Invalid Headroom settings");
		// Legacy definitions cannot distinguish a manual pin from a mise path.
		let binarySource: Settings["binarySource"] = previous ? previous.binarySource ?? "pinned" : "mise";
		if (options.binary !== undefined) binarySource = options.binary === "headroom" ? "mise" : "pinned";
		let binary: string;
		if (previous && options.binary === undefined && (!disabled || binarySource === "pinned")) {
			binary = previous.binary;
		} else {
			try { binary = await host.resolve(options.binary); }
			catch (error) {
				if (binarySource !== "mise") throw error;
				throw Error(`Cannot resolve Headroom via mise. Run ./scripts/install.sh, restart Pi and retry /headroom wrap: ${error}`);
			}
		}
		const tools = options.exclusions ?? previous?.exclusions ?? [];
		const extras = tools.map(t => t.trim().toLowerCase()).filter(t => t && !host.builtins.includes(t));
		return { port, mode, binary, binarySource, exclusions: [...new Set(["bash", ...extras])].sort() };
	}

	async function verify(def: Definition): Promise<Endpoint | undefined> {
		const job = await host.job(def);
		if (!job?.pid) return;
		const { pid } = job;
		const owner = await host.listener(def.port);
		if (!owner) return;
		if (owner !== pid) throw Error("Unrelated Headroom listener");
		const start = await host.process(def, pid);
		const health = await host.health(def.port);
		if (!health?.ready) return;
		const config = health.config;
		if (health.service !== "headroom-proxy" || health.status !== "healthy" || health.ready !== true ||
			health.version !== def.version || config?.pid !== pid || config.mode !== def.mode || config.optimize !== true ||
			!Array.isArray(config.exclude_tools) || !isDeepStrictEqual([...config.exclude_tools].sort(), [...host.builtins, ...def.exclusions].sort())) {
			throw Error(`Headroom health identity mismatch. ${conflict}`);
		}
		if (!isDeepStrictEqual(job, await host.job(def)) || await host.listener(def.port) !== pid ||
			await host.process(def, pid) !== start || await host.disabled()) throw Error("Headroom changed during verification");
		return Object.freeze({ url: `http://127.0.0.1:${def.port}`, version: def.version, pid,
			generation: `${def.id}:${job.runs}:${pid}:${start}` });
	}

	async function unload(def: Definition) {
		const job = await host.job(def);
		if (!job) return;
		await host.bootout();
		const deadline = performance.now() + Math.min(timeout, 10_000);
		do {
			if (!await host.job(def) && (!job.pid || (!host.alive(job.pid) && await host.listener(def.port) !== job.pid))) return;
			await sleep(100);
		} while (performance.now() < deadline);
		throw Error("Headroom unload timed out");
	}

	async function toggle(disabled: boolean) {
		await host.setDisabled(disabled);
		if (await host.disabled() !== disabled) throw Error("launchd did not confirm disablement change");
	}

	function start(options: Partial<Settings>, explicit: boolean) {
		return host.locked(async () => {
			const disabled = await host.disabled();
			if (disabled && !explicit) throw Error("Shared Headroom disabled; use /headroom wrap to restore");
			let def = await host.read();
			const loaded = await host.job(def);
			if (disabled && loaded) throw Error("Disabled job still loaded; complete /headroom stop --shared first");
			const wanted = await settings(options, disabled, def);
			if (def && !disabled && (!isDeepStrictEqual({ binarySource: "pinned", ...def }, { ...def, ...wanted }) || !await host.current(def))) throw Error(conflict);
			if (!loaded && await host.listener(wanted.port)) throw Error("Port already in use");
			// An explicit restart is also the upgrade boundary, even if the
			// executable was replaced in place at the same path.
			const previous = def;
			if (disabled || !def) def = await host.publish(wanted, def);
			let bootstrapError;
			try {
				if (disabled) await toggle(false);
				if (!loaded) {
					try { await host.bootstrap(); } catch (error) { bootstrapError = error; }
				}
				const deadline = performance.now() + timeout;
				do {
					const endpoint = await verify(def);
					if (endpoint) return endpoint;
					await sleep(200);
				} while (performance.now() < deadline);
				throw Error(`Headroom readiness timed out${bootstrapError ? `: ${bootstrapError}` : ""}`);
			} catch (error) {
				// Never tear down a previously running job on a failed health check.
				if (!loaded) {
					try {
						if (disabled) await toggle(true);
						await unload(def);
						if (!previous) await host.remove(def);
						else if (disabled) {
							if (!await host.current(previous)) {
								await host.remove(def);
								throw Error("Previous Headroom executable changed; cannot restore definition");
							}
							await host.writeDefinition(previous, def);
						}
					} catch (cleanup) { throw Error(`${error}; startup rollback incomplete: ${cleanup}`); }
				}
				throw error;
			}
		});
	}

	return {
		ensure: (options: Partial<Settings> = {}) => start(options, false),
		wrap: (options: Partial<Settings> = {}) => start(options, true),
		async inspect() {
			if (await host.disabled()) throw Error("Shared Headroom disabled");
			const def = await host.read();
			if (!def) { await host.job(undefined); return; }
			return verify(def);
		},
		stop: () => host.locked(async () => {
			const disabled = await host.disabled();
			const def = await host.read();
			await host.job(def);
			if (!disabled) await toggle(true);
			if (def) {
				try { await unload(def); } catch (error) { throw Error(`Headroom disabled but unload incomplete: ${error}`); }
			}
		}),
		remove: () => host.locked(async () => {
			const def = await host.read();
			if (!await host.disabled() || await host.job(def)) throw Error("Run /headroom stop --shared first");
			if (def) await host.remove(def);
		}),
	};
}
