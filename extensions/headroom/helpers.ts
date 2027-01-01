import { createHash } from "node:crypto";
import { streamSimpleOpenAICodexResponses as streamCodex } from "@earendil-works/pi-ai/compat";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";

import type { Settings } from "./launch-agent.ts";

export type HeadroomMode = "token" | "cache";
export type HeadroomAction = "wrap" | "stop" | "status";

export type HeadroomOptions =
	| { action: "status" }
	| { action: "stop"; shared?: true }
	| { action: "wrap"; external: true; port: number }
	| ({ action: "wrap"; external?: false } & Partial<Settings>);

export interface ProviderOverride {
	provider: "openai-codex" | "openai" | "anthropic";
	config: ProviderConfig;
}

export function parseHeadroomArgs(args: string, env: NodeJS.ProcessEnv = process.env): HeadroomOptions {
	const tokens = tokenizeArgs(args);
	const action = parseAction(tokens.shift());
	if (action === "stop" && tokens.length === 1 && tokens[0] === "--shared") return { action, shared: true };
	if (action !== "wrap") {
		if (tokens.length) throw Error("Usage: /headroom status or /headroom stop [--shared]");
		return { action };
	}

	const settings: Partial<Settings> = {};
	let external = false;
	while (tokens.length) {
		const token = tokens.shift()!;
		if (token === "--external") {
			external = true;
			continue;
		}
		const [flag, inline] = token.split(/=(.*)/s);
		const value = (inline ?? tokens.shift())?.trim();
		if (flag === "--port" || flag === "-p") {
			const port = parsePort(value);
			if (!port) throw Error("--port requires a valid port number");
			settings.port = port;
		} else if (flag === "--mode") {
			const mode = parseMode(value);
			if (!mode) throw Error("--mode must be token or cache");
			settings.mode = mode;
		} else if (flag === "--bin" || flag === "--binary") {
			if (!value || value.startsWith("-")) throw Error("--bin requires an absolute binary path");
			settings.binary = value;
		} else throw Error(`Unknown /headroom option: ${token}`);
	}
	if (external) {
		if (!settings.port || settings.mode || settings.binary) throw Error("Usage: /headroom wrap --external --port <port>");
		return { action, external, port: settings.port };
	}
	if (!settings.port && env.HEADROOM_PORT?.trim()) {
		const port = parsePort(env.HEADROOM_PORT.trim());
		if (!port) throw Error("HEADROOM_PORT must be a valid port number");
		settings.port = port;
	}
	if (!settings.mode && env.HEADROOM_MODE?.trim()) {
		const mode = parseMode(env.HEADROOM_MODE.trim());
		if (!mode) throw Error("HEADROOM_MODE must be token or cache");
		settings.mode = mode;
	}
	if (!settings.binary && env.HEADROOM_BIN?.trim()) settings.binary = env.HEADROOM_BIN.trim();
	if (env.HEADROOM_EXCLUDE_TOOLS !== undefined) settings.exclusions = env.HEADROOM_EXCLUDE_TOOLS.split(",");
	return { action, ...settings };
}

export function buildProviderOverrides(port: number, cwd: string, codex = streamCodex): ProviderOverride[] {
	const base = `http://127.0.0.1:${port}`;
	return [
		{
			provider: "openai-codex",
			config: {
				baseUrl: `${base}/v1`,
				api: "openai-codex-responses",
				// Headroom 0.47 requires project identity for CCR. Never send the workspace path.
				headers: { "x-headroom-project-id": createHash("sha256").update(cwd).digest("hex") },
				streamSimple: (model, context, options) => codex({ ...model, api: "openai-codex-responses" }, context, { ...options, transport: "sse" }),
			},
		},
		{ provider: "openai", config: { baseUrl: `${base}/v1` } },
		{ provider: "anthropic", config: { baseUrl: base } },
	];
}

export function getInstallGuidance(binary = "headroom"): string {
	return `Headroom binary not found: ${binary}. Check mise which headroom, run mise run --skip-tools sync or pass --bin /absolute/path/to/headroom.`;
}

export function formatStatus(input: {
	routing: "enabled" | "disabled" | "bypassed" | "routing_pending";
	shared: string;
	local: string;
	baseUrl?: string;
	health?: unknown;
	stats?: unknown;
}): string {
	const lines = [
		`Headroom: ${input.routing === "routing_pending" ? "pending model switch" : input.routing}`,
		`Shared service: ${input.shared}`,
		`Local route: ${input.local}`,
	];

	if (!input.baseUrl) return lines.join("\n");
	lines.push(`URL: ${input.baseUrl}`);
	const health = input.health as { status?: unknown; ready?: unknown; version?: unknown } | undefined;
	if (health) {
		lines.push(`Health: ${String(health.status ?? "unknown")}${health.ready === false ? " (not ready)" : ""}`);
		if (health.version) lines.push(`Version: ${String(health.version)}`);
	} else {
		lines.push("Health: unreachable");
	}

	const stats = input.stats as { summary?: { api_requests?: unknown; compression?: { total_tokens_removed?: unknown; avg_compression_pct?: unknown } } } | undefined;
	if (stats?.summary) {
		lines.push("Service-wide statistics (all clients):");
		lines.push(`Requests: ${String(stats.summary.api_requests ?? 0)}`);
		const compression = stats.summary.compression;
		if (compression) {
			lines.push(`Tokens removed: ${String(compression.total_tokens_removed ?? 0)}`);
			lines.push(`Average compression: ${String(compression.avg_compression_pct ?? 0)}%`);
		}
	}

	return lines.join("\n");
}

function parseAction(token: string | undefined): HeadroomAction {
	if (!token || token === "status") return "status";
	if (token === "wrap" || token === "on" || token === "start") return "wrap";
	if (token === "stop" || token === "off") return "stop";
	throw new Error("Usage: /headroom wrap|stop|status [--port <port>] [--mode token|cache] [--bin <headroom>]");
}

function parsePort(value: string | undefined): number | null {
	if (!value) return null;
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
	return port;
}

function parseMode(value: string | undefined): HeadroomMode | null {
	if (value === "token" || value === "cache") return value;
	return null;
}

function tokenizeArgs(args: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: '"' | "'" | null = null;

	for (let index = 0; index < args.length; index++) {
		const char = args[index];

		if (quote) {
			if (char === "\\" && index + 1 < args.length) {
				current += args[index + 1];
				index += 1;
				continue;
			}
			if (char === quote) {
				quote = null;
				continue;
			}
			current += char;
			continue;
		}

		if (char === "\\" && index + 1 < args.length) {
			current += args[index + 1];
			index += 1;
			continue;
		}

		if (char === '"' || char === "'") {
			quote = char;
			continue;
		}

		if (/\s/.test(char)) {
			if (current.length > 0) {
				tokens.push(current);
				current = "";
			}
			continue;
		}

		current += char;
	}

	if (current.length > 0) {
		tokens.push(current);
	}

	return tokens;
}
