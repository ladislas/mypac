import { execFile } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { connect } from "node:net";
import { Readable } from "node:stream";
import { promisify } from "node:util";

// Transport experiment only. Never pass a checked URL to fetch: that can
// open a different connection. Match the accepted end, not the LISTEN fd.
export async function probeRequest(approved, inspect, path, init) {
	const { hostname, port } = new URL(approved.url);
	if (hostname !== "127.0.0.1" || !port || !approved.generation) throw Error("Invalid probe target");
	const timeout = AbortSignal.timeout(15000);
	const signal = init.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
	const socket = connect({ host: hostname, port, signal });
	// The peer can disappear while lsof or the supervisor is running.
	socket.on("error", () => {});
	try {
		await once(socket, "connect");
		const peer = `n${hostname}:${port}->${hostname}:${socket.localPort}`;
		const { stdout } = await promisify(execFile)("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:ESTABLISHED", "-Fpn"]);
		const owners = [];
		let pid;
		for (const line of stdout.split("\n")) {
			if (line.startsWith("p")) pid = Number(line.slice(1));
			if (line === peer) owners.push(pid);
		}
		if (owners.length !== 1 || owners[0] !== approved.pid) throw Error("Unverified receiver");
		const current = await inspect();
		if (current?.generation !== approved.generation || current.pid !== approved.pid || current.url !== approved.url || socket.destroyed) {
			throw Error("Stale generation");
		}
		signal.throwIfAborted();
		const req = request({
			hostname, port, path, method: init.method, signal, createConnection: () => socket,
			headers: { ...Object.fromEntries(new Headers(init.headers)), connection: "close" },
		});
		req.end(init.body);
		const [res] = await once(req, "response");
		return new Response(Readable.toWeb(res), { status: res.statusCode, headers: res.headers });
	} catch (error) {
		socket.destroy();
		throw error;
	}
}
