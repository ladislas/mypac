import type { Endpoint } from "./controller.ts";
import type { HeadroomOptions } from "./helpers.ts";
import { health } from "./launch-agent.ts";

// Only intent crosses Pi's extension reload boundary. Registrations and
// verified endpoints belong to one binding, never to the shared service.
export type Wrap = Extract<HeadroomOptions, { action: "wrap" }>;
export type LocalIntent = { choice?: "off" | Wrap };
const key = Symbol.for("mypac.headroom.intent");
export function processIntent(): LocalIntent {
	const owner = process as NodeJS.Process & { [key]?: LocalIntent };
	return owner[key] ??= {};
}

export type Route = { kind: "managed"; endpoint: Endpoint } | { kind: "external"; endpoint: { url: string }; bash: boolean };

export async function externalRoute(port: number): Promise<Extract<Route, { kind: "external" }>> {
	const result = await health(port);
	if (result?.service !== "headroom-proxy" || result.status !== "healthy" || result.ready !== true) {
		throw Error(`No ready external Headroom proxy on port ${port}`);
	}
	const tools = result.config?.exclude_tools;
	return { kind: "external", endpoint: { url: `http://127.0.0.1:${port}` }, bash: Array.isArray(tools) && tools.includes("bash") };
}

export async function readStats(url: string): Promise<unknown> {
	const response = await fetch(`${url}/stats`, { redirect: "error", signal: AbortSignal.timeout(3000) });
	if (response.ok) return response.json();
}
