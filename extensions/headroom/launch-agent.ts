import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, link, lstat, mkdir, open, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

export type Settings = { port: number; mode: "cache" | "token"; binary: string; binarySource?: "mise" | "pinned"; exclusions: string[] };
export type Definition = Settings & { id: string; version: string; stamp: string };

// Headroom merges these with HEADROOM_EXCLUDE_TOOLS. Compare the full
// effective set, including when a caller explicitly supplies a built-in.
const builtins = "Edit Glob Grep Read Skill WebFetch WebSearch Write caveman_retrieve edit glob grep headroom_retrieve read read_file skill view web_fetch web_search write".split(" ");
const run = promisify(execFile);
const launchctl = "/bin/launchctl";

export function parseDisabled(output: string, label: string) {
	const body = /^disabled services = \{([\s\S]*)\}$/.exec(output.trim());
	if (!body) throw Error("Unknown launchd disablement format");
	let disabled;
	for (const line of body[1].trim().split("\n").filter(Boolean)) {
		const match = /^"([^"]+)" => (enabled|disabled)$/.exec(line.trim());
		if (!match) throw Error("Ambiguous launchd override");
		if (match[1] !== label) continue;
		if (disabled !== undefined) throw Error("Duplicate launchd override");
		disabled = match[2] === "disabled";
	}
	return disabled ?? false;
}

function proxyArgs({ port, mode }: Settings) {
	return ["proxy", "--host", "127.0.0.1", "--port", String(port), "--workers", "1", "--mode", mode];
}

async function fingerprint(binary: string) {
	const s = await stat(binary, { bigint: true });
	return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
}

async function interpreterOf(binary: string) {
	const file = await open(binary, "r");
	try {
		const { buffer } = await file.read(Buffer.alloc(1024));
		return buffer.toString().match(/^#!(\/[^\n]+)\n/)?.[1];
	} finally { await file.close(); }
}

type Health = {
	service: string; status: string; ready: boolean; version: string;
	config: { pid: number; mode: string; optimize: boolean; exclude_tools: string[] };
};

export function health(port: number) {
	return new Promise<Health | undefined>(resolve => {
		// Fresh loopback connection only; never follow redirects or use a proxy.
		const req = get({ host: "127.0.0.1", port, path: "/health", agent: false, signal: AbortSignal.timeout(1000) }, res => {
			let data = "";
			res.setEncoding("utf8").on("data", chunk => {
				data += chunk;
				if (data.length > 65536) req.destroy(Error("Oversized health response"));
			}).on("error", () => resolve(undefined)).on("end", () => {
				try { resolve(res.statusCode === 200 ? JSON.parse(data) : undefined); } catch { resolve(undefined); }
			});
		});
		req.on("error", () => resolve(undefined));
	});
}

export function launchAgent(label = "dev.ladislas.mypac.headroom", directory = join(userInfo().homedir, "Library/Application Support/mypac/headroom")) {
	const domain = `gui/${userInfo().uid}`;
	const target = `${domain}/${label}`;
	const path = join(directory, `${label}.plist`);
	const env = { HOME: directory, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HEADROOM_TELEMETRY: "off" };
	const options = { timeout: 3000, env };
	const ctl = async (...args: string[]) => (await run(launchctl, args, options)).stdout;

	function plist(def: Definition) {
		const { binary, port, mode, exclusions, id } = def;
		if ((def.binarySource !== undefined && !["mise", "pinned"].includes(def.binarySource)) ||
			!isAbsolute(binary) || /[\r\n]/.test(binary) || !Number.isInteger(port) || port < 1 || port > 65535 ||
			!["cache", "token"].includes(mode) || !/^[a-f0-9-]{36}$/.test(id) || !exclusions.includes("bash") ||
			exclusions.some(t => /[,\r\n]/.test(t))) throw Error("Invalid Headroom definition");
		// launchd can inherit session variables. Clear them before executing Headroom.
		const args = ["/usr/bin/env", "-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), `PAC_JOB_ID=${id}`,
			`HEADROOM_EXCLUDE_TOOLS=${exclusions.join(",")}`, binary, ...proxyArgs(def)];
		return { Label: label, ProgramArguments: args, WorkingDirectory: directory, KeepAlive: true, ThrottleInterval: 3, PacHeadroom: def };
	}

	async function privatePath(file: string, dir = false) {
		const s = await lstat(file);
		if (s.uid !== userInfo().uid || (s.mode & 0o077) || !(dir ? s.isDirectory() : s.isFile())) throw Error(`Unsafe Headroom path: ${file}`);
	}

	return {
		builtins,
		async current(def: Definition) {
			try { return await fingerprint(def.binary) === def.stamp; }
			catch (error: any) { if (error.code === "ENOENT") return false; throw error; }
		},
		alive(pid: number) {
			try { process.kill(pid, 0); return true; }
			catch (error: any) { if (error.code === "ESRCH") return false; throw error; }
		},
		// macOS lockf(1) on an inherited descriptor leaves the flock held by
		// this process until close, including across async readiness checks.
		async locked<T>(fn: () => Promise<T>) {
			if (process.platform !== "darwin") throw Error("GUI launchd unavailable");
			await mkdir(directory, { recursive: true, mode: 0o700 });
			await privatePath(directory, true);
			const dir = await open(directory, "r");
			try {
				await new Promise<void>((resolve, reject) => {
					const lock = spawn("/usr/bin/lockf", ["-t", "90", "3"], { stdio: ["ignore", "ignore", "ignore", dir.fd], timeout: 91000 });
					lock.on("error", reject).on("close", code => code === 0 ? resolve() : reject(Error("Cannot acquire Headroom directory lock")));
				});
				return await fn();
			} finally { await dir.close(); }
		},
		async disabled() {
			try { return parseDisabled(await ctl("print-disabled", domain), label); }
			catch (error) { throw Error(`GUI launchd unavailable or disablement unknown: ${error}`); }
		},
		setDisabled: (value: boolean) => ctl(value ? "disable" : "enable", target),
		bootstrap: () => ctl("bootstrap", domain, path),
		bootout: () => ctl("bootout", target),
		async resolve(binary = "headroom") {
			if (!isAbsolute(binary)) {
				if (binary !== "headroom") throw Error("Specify an absolute Headroom binary");
				const home = userInfo().homedir;
				binary = (await run("mise", ["which", "headroom"], { cwd: home, env: { HOME: home, PATH: process.env.PATH }, timeout: 5000 })).stdout.trim();
			}
			if (!isAbsolute(binary)) throw Error("Cannot resolve Headroom executable");
			return realpath(binary);
		},
		async publish(settings: Settings, replace?: Definition) {
			const version = (await run(settings.binary, ["--version"], { env, cwd: directory, timeout: 10000 })).stdout.trim().match(/^headroom, version (\S+)$/)?.[1];
			if (!version) throw Error("Cannot establish Headroom version");
			return this.writeDefinition({ ...settings, id: randomUUID(), version, stamp: await fingerprint(settings.binary) }, replace);
		},
		async writeDefinition(def: Definition, replace?: Definition) {
			const tmp = `${path}.${def.id}`;
			await writeFile(tmp, JSON.stringify(plist(def)), { mode: 0o600, flag: "wx" });
			try {
				await run("/usr/bin/plutil", ["-convert", "xml1", tmp], options);
				await chmod(tmp, 0o600);
				if (replace) {
					if (!isDeepStrictEqual(replace, await this.read())) throw Error("Headroom definition changed before replacement");
					await rename(tmp, path);
					return def;
				}
				await link(tmp, path);
			} finally { await unlink(tmp).catch(error => { if (error.code !== "ENOENT") throw error; }); }
			return def;
		},
		async read(): Promise<Definition | undefined> {
			try { await privatePath(directory, true); await privatePath(path); }
			catch (error: any) { if (error.code === "ENOENT") return; throw error; }
			const data = JSON.parse((await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], options)).stdout);
			if (!data.PacHeadroom || !isDeepStrictEqual(data, plist(data.PacHeadroom))) throw Error("Unrecognized Headroom plist");
			return data.PacHeadroom;
		},
		async remove(expected: Definition) {
			if (!isDeepStrictEqual(expected, await this.read())) throw Error("Headroom definition changed before removal");
			await unlink(path);
		},
		async job(def?: Definition) {
			let output;
			try { output = await ctl("print", target); }
			catch (error: any) {
				if (error.code === 113 && error.stderr.includes(`Could not find service "${label}"`)) return;
				throw error;
			}
			const lines = output.split("\n");
			const args = output.match(/^\targuments = \{\n([\s\S]*?)\n\t\}$/m)?.[1].split("\n").map(line => line.slice(2));
			if (!def || lines[0] !== `${target} = {` || !lines.includes(`\tpath = ${await realpath(path)}`) ||
				!lines.includes("\ttype = LaunchAgent") || !/^\tproperties = .*\bkeepalive\b/m.test(output) ||
				!lines.includes("\tprogram = /usr/bin/env") || !lines.includes(`\tworking directory = ${directory}`) ||
				!isDeepStrictEqual(args, plist(def).ProgramArguments)) throw Error("Unrecognized launchd job; refusing control");
			const pid = output.match(/^\tpid = (\d+)$/m)?.[1];
			const runs = output.match(/^\truns = (\d+)$/m)?.[1];
			if (!runs) throw Error("Unknown launchd run identity");
			return { pid: pid ? Number(pid) : undefined, runs };
		},
		async listener(port: number) {
			let output;
			try { output = (await run("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"], options)).stdout; }
			catch (error: any) { if (error.code === 1 && !error.stderr && !error.stdout) return; throw error; }
			const match = /^p(\d+)\nf\d+\nn127\.0\.0\.1:(\d+)\n$/.exec(output);
			if (!match || Number(match[2]) !== port) throw Error("Ambiguous Headroom listener");
			return Number(match[1]);
		},
		async process(def: Definition, pid: number) {
			const output = (await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "lstart=,command="], options)).stdout;
			const start = output.slice(0, 24);
			const command = output.slice(24).trim();
			const args = proxyArgs(def).join(" ");
			const interpreter = await interpreterOf(def.binary);
			const executable = (await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "comm="], options)).stdout.trim();
			// The mise entrypoint re-execs Python in isolated module mode.
			const commands = interpreter ? [`${interpreter} ${def.binary} ${args}`, `${interpreter} -P -m headroom.cli ${args}`] : [`${def.binary} ${args}`];
			if (await fingerprint(def.binary) !== def.stamp || executable !== (interpreter ?? def.binary) || !commands.includes(command)) {
				throw Error("Headroom executable changed; use /headroom stop --shared then /headroom wrap");
			}
			return start;
		},
		health,
	};
}
