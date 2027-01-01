import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { promises as fs } from "node:fs";
import path from "node:path";
import { buildProviderOverrides, formatStatus, getInstallGuidance, parseHeadroomArgs } from "./helpers.ts";
import { controller } from "./controller.ts";
import { externalRoute, processIntent, readStats, type LocalIntent, type Route, type Wrap } from "./runtime.ts";
import { didHeadroomStatsCountersReset, extractHeadroomStatsSnapshot, extractSessionHeadroomSavings, publishHeadroomFooterState, type HeadroomFooterState, type HeadroomFooterStatus, type HeadroomStatsSnapshot } from "./state.ts";

const STATUS_KEY = "headroom";
const SESSION_HANDOFF_REASONS = new Set(["new", "resume", "fork", "reload"]);

// The native Codex guard always owns its route. It can deny other routes
// synchronously without exposing account state to Headroom.
export interface ManagedCodexRouting {
	mypacHeadroomAllows(provider: string): boolean;
}

type Registry = ExtensionContext["modelRegistry"];

function managedCodex(registry: Registry): Partial<ManagedCodexRouting> | undefined {
	return registry.getRegisteredNativeProvider("openai-codex") as Partial<ManagedCodexRouting> | undefined;
}

type CommandContext = ExtensionCommandContext;
type HeadroomContext = Pick<ExtensionContext, "cwd" | "mode" | "hasUI" | "ui" | "model" | "modelRegistry">;
interface HeadroomExtensionOptions {
	service?: ReturnType<typeof controller>;
	intent?: LocalIntent;
	external?: typeof externalRoute;
	stats?: typeof readStats;
	readGlobalSettings?: () => Promise<unknown>;
}
type HeadroomStatus = "enabled" | "disabled" | "starting" | "error" | "routing_pending" | "bypassed";

async function readGlobalSettings(): Promise<unknown> {
	try {
		const raw = await fs.readFile(path.join(getAgentDir(), "settings.json"), "utf8");
		return JSON.parse(raw);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

function isHeadroomAutoStartEnabled(settings: unknown): boolean {
	return Boolean(
		settings
		&& typeof settings === "object"
		&& (settings as { headroom?: { enabled?: unknown } }).headroom?.enabled === true,
	);
}

export function registerHeadroomExtension(
	pi: ExtensionAPI,
	extensionOptions: HeadroomExtensionOptions = {},
): void {
	const { service = controller(), intent = processIntent(), external = externalRoute, stats = readStats } = extensionOptions;
	let active: Route | undefined;
	const readSettings = extensionOptions.readGlobalSettings ?? readGlobalSettings;
	const registrations = new Map<string, NonNullable<ReturnType<Registry["getRegisteredProviderConfig"]>>>();
	let operation = 0;
	let routingRevision = 0;
	let statsRevision = 0;
	let pendingReselection = false;
	let lastFooterStatus: HeadroomFooterStatus = "not_started";
	let sessionBaselineStats: HeadroomStatsSnapshot | null = null;

	function publishFooterState(state: HeadroomFooterState): void {
		lastFooterStatus = state.status;
		if (state.status === "not_started" || state.status === "bypassed" || state.status === "routing_pending") sessionBaselineStats = null;
		publishHeadroomFooterState(pi, state);
	}

	function setStatus(ctx: HeadroomContext, status: HeadroomStatus): void {
		if (!ctx.hasUI) return;
		const theme = ctx.ui.theme;
		if (status === "bypassed") {
			ctx.ui.setStatus(STATUS_KEY, theme.fg("dim", "Headroom bypassed"));
			return;
		}
		if (status === "enabled") {
			ctx.ui.setStatus(STATUS_KEY, theme.fg("success", "✓") + theme.fg("dim", " Headroom"));
			return;
		}
		if (status === "starting") {
			ctx.ui.setStatus(STATUS_KEY, theme.fg("dim", "⏳ Headroom starting..."));
			return;
		}
		if (status === "routing_pending") {
			ctx.ui.setStatus(STATUS_KEY, theme.fg("warning", "⚠") + theme.fg("dim", " Headroom pending model switch"));
			return;
		}
		if (status === "error") {
			ctx.ui.setStatus(STATUS_KEY, theme.fg("error", "❌") + theme.fg("dim", " Headroom error"));
			return;
		}
		ctx.ui.setStatus(STATUS_KEY, undefined);
	}

	function notify(ctx: HeadroomContext, message: string, level: "info" | "warning" | "error"): void {
		if (ctx.hasUI) ctx.ui.notify(message, level);
	}

	function setWorkingMessage(ctx: HeadroomContext, message: string | undefined): void {
		if (ctx.mode !== "tui") return;
		ctx.ui.setWorkingMessage(message);
		ctx.ui.setWorkingVisible(Boolean(message));
	}

	function owns(registry: Registry, provider: string): boolean {
		const config = registrations.get(provider);
		return !!config && registry.getRegisteredProviderConfig(provider) === config
			&& !registry.getRegisteredNativeProvider(provider);
	}

	function routingState({ model, modelRegistry }: Pick<HeadroomContext, "model" | "modelRegistry">) {
		if (!active) return "disabled";
		if (model && !owns(modelRegistry, model.provider)) return "bypassed";
		return pendingReselection ? "routing_pending" : "enabled";
	}

	function routingDetails(ctx: HeadroomContext): string {
		const routed = [...registrations.keys()].filter((name) => owns(ctx.modelRegistry, name));
		const label = routingState(ctx) === "routing_pending" ? "Registered providers" : "Routed providers";
		const lines = [label + ": " + (routed.join(", ") || "none")];
		if (managedCodex(ctx.modelRegistry)?.mypacHeadroomAllows) {
			lines.push("openai-codex: guarded direct SSE; managed requests bypass Headroom compression.");
		}
		if (ctx.model?.provider && !routed.includes(ctx.model.provider)) {
			lines.push("Current provider is " + ctx.model.provider + "; not routed through Headroom.");
		}
		return lines.join("\n");
	}

	async function reselectCurrentModel(ctx: HeadroomContext): Promise<boolean> {
		if (!ctx.model) return true;
		const thinkingLevel = pi.getThinkingLevel();
		let failureDetail = "setModel returned false";
		try {
			const selected = await pi.setModel(ctx.model);
			if (selected) {
				pi.setThinkingLevel(thinkingLevel);
				return true;
			}
		} catch (error) {
			failureDetail = error instanceof Error ? error.message : String(error);
		}
		notify(ctx, `Note: could not reselect the current model (${failureDetail}); routing changes apply after the next model selection.`, "warning");
		return false;
	}

	function removeOverride(registry: Registry, provider: string): void {
		if (owns(registry, provider)) pi.unregisterProvider(provider);
		registrations.delete(provider);
	}

	function applyProviderOverrides(port: number, { modelRegistry: registry, cwd }: HeadroomContext, onlyMissing = false): boolean {
		let changed = false;
		for (const { provider, config } of buildProviderOverrides(port, cwd)) {
			if (registry.getRegisteredNativeProvider(provider)
				|| (registry.getRegisteredProviderConfig(provider) && !owns(registry, provider))
				|| managedCodex(registry)?.mypacHeadroomAllows?.(provider) === false) {
				if (registrations.has(provider)) changed = true;
				removeOverride(registry, provider);
				continue;
			}
			if (onlyMissing && owns(registry, provider)) continue;
			pi.registerProvider(provider, config);
			changed = true;
			// Pi merges overrides into a new config object. Its identity detects later takeovers.
			const effective = registry.getRegisteredProviderConfig(provider);
			if (effective) registrations.set(provider, effective);
		}
		return changed;
	}

	function removeProviderOverrides(registry: Registry): void {
		for (const provider of registrations.keys()) removeOverride(registry, provider);
	}

	function extractCurrentSessionHeadroomSavings(stats: unknown): Pick<HeadroomFooterState, "tokensSaved" | "compressionPercent"> {
		const currentStats = extractHeadroomStatsSnapshot(stats);
		if (currentStats && (!sessionBaselineStats || didHeadroomStatsCountersReset(currentStats, sessionBaselineStats))) {
			sessionBaselineStats = currentStats;
		}
		return extractSessionHeadroomSavings(stats, sessionBaselineStats);
	}

	function portOf(route: Route) {
		return Number(new URL(route.endpoint.url).port || 80);
	}

	async function current(route: Route) {
		if (route.kind === "external") return true;
		const endpoint = await service.inspect().catch(() => undefined);
		return endpoint?.generation === route.endpoint.generation;
	}

	function clear(ctx: HeadroomContext, status: "not_started" | "error") {
		routingRevision++;
		active = undefined;
		pendingReselection = false;
		sessionBaselineStats = null;
		setStatus(ctx, status === "error" ? "error" : "disabled");
		publishFooterState({ status });
		removeProviderOverrides(ctx.modelRegistry);
	}

	async function refreshHeadroomStats(ctx: HeadroomContext, status: "working" | "error" = lastFooterStatus === "error" ? "error" : "working") {
		const route = active;
		const routing = routingState(ctx);
		if (!route || routing === "disabled") return;
		const revision = routingRevision;
		const request = ++statsRevision;
		const snapshot = routing === "enabled" ? await stats(route.endpoint.url).catch(() => undefined) : undefined;
		const valid = await current(route);
		if (request !== statsRevision || revision !== routingRevision || route !== active) return;
		if (!valid) {
			clear(ctx, "error");
			return;
		}
		publishStats(ctx, status, snapshot);
	}

	function publishStats(ctx: HeadroomContext, status: "working" | "error", snapshot: unknown) {
		const latest = routingState(ctx);
		if (latest === "bypassed" || latest === "routing_pending") publishFooterState({ status: latest });
		if (latest === "enabled") {
			publishFooterState(snapshot ? { status, ...extractCurrentSessionHeadroomSavings(snapshot) } : { status });
			return snapshot;
		}
	}

	async function bind(ctx: HeadroomContext, route: Route, options: Wrap, announce: boolean) {
		const previous = active;
		routingRevision++;
		try {
			applyProviderOverrides(portOf(route), ctx);
		} catch (error) {
			notify(ctx, `Failed to register Headroom routing: ${error}`, "error");
			try {
				const revision = routingRevision;
				const valid = previous && await current(previous);
				if (revision !== routingRevision) return;
				if (valid) {
					applyProviderOverrides(portOf(previous), ctx);
					setStatus(ctx, routingState(ctx));
					await refreshHeadroomStats(ctx);
				} else clear(ctx, "error");
			} catch (rollback) {
				notify(ctx, `Failed to restore Headroom routing: ${rollback}`, "error");
				clear(ctx, "error");
			}
			return;
		}
		active = route;
		intent.choice = options;
		sessionBaselineStats = null;
		const selected = await reselectCurrentModel(ctx);
		if (route !== active) return;
		pendingReselection = !selected;
		routingRevision++;
		const routing = routingState(ctx);
		setStatus(ctx, routing);
		if (announce) {
			const label = routing === "routing_pending" ? "pending model switch" : routing;
			notify(ctx, `Headroom ${label} on ${route.endpoint.url} (${route.kind})\n${routingDetails(ctx)}`, selected ? "info" : "warning");
		}
		if (route.kind === "external" && !route.bash) {
			notify(ctx, "Codex workaround not fully active: the external proxy did not confirm that bash is excluded from lossy compression.", "warning");
		}
		await refreshHeadroomStats(ctx, "working");
	}

	async function wrap(ctx: HeadroomContext, options: Wrap, explicit: boolean) {
		const attempt = ++operation;
		if (!explicit) setStatus(ctx, "starting");
		const previous = active;
		let route: Route;
		try {
			if (options.external) route = await external(options.port);
			else {
				const { action, external, ...settings } = options;
				const endpoint = explicit ? await service.wrap(settings) : await service.ensure(settings);
				route = { kind: "managed", endpoint };
			}
		} catch (error) {
			const valid = previous && await current(previous);
			if (attempt !== operation) return;
			if (valid) setStatus(ctx, routingState(ctx));
			else {
				clear(ctx, "error");
				if (previous) await reselectCurrentModel(ctx);
			}
			let message = String(error);
			if (!options.external && (error as NodeJS.ErrnoException).code === "ENOENT") message = getInstallGuidance(options.binary);
			if (message.includes("GUI launchd unavailable")) message += ". Use /headroom wrap --external --port <port> with a trusted proxy.";
			notify(ctx, message, "error");
			return;
		}
		if (attempt === operation) await bind(ctx, route, options, explicit);
	}

	// Never replay a provider request. Recheck the guard even on an external
	// route; a new managed generation must still satisfy this window's options.
	async function reconcile(ctx: HeadroomContext) {
		const choice = intent.choice;
		if (!choice || choice === "off") return;
		if (!choice.external) {
			const revision = routingRevision;
			const endpoint = await service.inspect().catch(() => undefined);
			if (revision !== routingRevision) return;
			if (active?.kind !== "managed" || active.endpoint.generation !== endpoint?.generation) {
				if (active) clear(ctx, "error");
				if (endpoint) await wrap(ctx, choice, false);
				return;
			}
		}
		try {
			if (!active || !applyProviderOverrides(portOf(active), ctx, true)) return;
		} catch (error) {
			clear(ctx, "error");
			notify(ctx, `Failed to reconcile Headroom routing: ${error}`, "error");
			return;
		}
		routingRevision++;
		setStatus(ctx, routingState(ctx));
		await refreshHeadroomStats(ctx);
	}

	async function handleStop(ctx: CommandContext, shared: boolean) {
		await ctx.waitForIdle();
		operation++;
		const externalSelected = intent.choice && intent.choice !== "off" && intent.choice.external;
		if (!shared || !externalSelected) {
			intent.choice = "off";
			const wasEnabled = !!active;
			clear(ctx, "not_started");
			if (wasEnabled) await reselectCurrentModel(ctx);
			if (wasEnabled && !shared) notify(ctx, "Headroom disabled locally; provider routing restored.", "info");
		}
		if (shared) {
			await service.stop();
			notify(ctx, "Shared Headroom disabled and unloaded.", "info");
		}
	}

	async function inspectService() {
		try {
			const endpoint = await service.inspect();
			const shared = endpoint ? `ready at ${endpoint.url} (PID ${endpoint.pid})` : "not running or not ready";
			return { endpoint, shared };
		} catch (error) { return { endpoint: undefined, shared: String(error) }; }
	}

	async function handleStatus(ctx: CommandContext) {
		const revision = routingRevision;
		const attempt = operation;
		const request = ++statsRevision;
		const superseded = () => revision !== routingRevision || attempt !== operation || request !== statsRevision;
		let { endpoint, shared } = await inspectService();
		if (superseded()) return;

		const externalRoute = active?.kind === "external" ? active : undefined;
		const url = externalRoute?.endpoint.url ?? endpoint?.url;
		const externalHealth = externalRoute && await external(portOf(externalRoute)).then(() => ({ status: "healthy" }), () => undefined);
		if (superseded()) return;
		let snapshot = url && (!active || routingState(ctx) === "enabled") ? await stats(url).catch(() => undefined) : undefined;
		if (superseded()) return;

		// A transition is itself a status result. Discard its old counters,
		// not the notification, and never bind the replacement from status.
		if (!externalRoute && endpoint) {
			const latest = await inspectService();
			if (superseded()) return;
			if (endpoint.generation !== latest.endpoint?.generation) {
				snapshot = undefined;
				endpoint = latest.endpoint;
				shared = `changed during status: ${latest.shared}`;
			}
		}
		if (active?.kind === "managed" && active.endpoint.generation !== endpoint?.generation) clear(ctx, "error");
		const health = externalRoute ? externalHealth : endpoint && { status: "healthy", version: endpoint.version };
		if (active) snapshot = publishStats(ctx, health ? "working" : "error", snapshot);
		notify(ctx, formatStatus({
			routing: routingState(ctx), shared, local: active?.kind ?? "off",
			baseUrl: externalRoute?.endpoint.url ?? endpoint?.url, health, stats: snapshot,
		}) + "\n" + routingDetails(ctx), health ? "info" : "warning");
	}

	pi.registerCommand("headroom", {
		description: "Route Pi providers: /headroom wrap [--port <port>] [--mode token|cache] [--bin <headroom>] | wrap --external --port <port> | stop [--shared] | status",
		handler: async (args, ctx) => {
			try {
				const options = parseHeadroomArgs(args);
				if (options.action === "status") await handleStatus(ctx);
				else if (options.action === "stop") await handleStop(ctx, !!options.shared);
				else {
					setStatus(ctx, "starting");
					notify(ctx, "Starting Headroom proxy routing...", "info");
					setWorkingMessage(ctx, "Starting Headroom proxy...");
					try {
						await ctx.waitForIdle();
						await wrap(ctx, options, true);
					} finally { setWorkingMessage(ctx, undefined); }
				}
			} catch (error) { notify(ctx, String(error), "error"); }
		},
	});

	pi.on("model_select", async (event, ctx) => {
		if (!active) return;
		routingRevision++;
		pendingReselection = false;
		const selection = { ...ctx, model: event.model, modelRegistry: ctx.modelRegistry };
		setStatus(ctx, routingState(selection));
		await refreshHeadroomStats(ctx, "working");
	});

	pi.on("before_agent_start", async (_event, ctx) => { await reconcile(ctx); });
	pi.on("turn_start", async (event, ctx) => {
		if (event.turnIndex > 0) await reconcile(ctx);
	});
	pi.on("turn_end", async (_event, ctx) => { await refreshHeadroomStats(ctx); });

	pi.on("session_start", async (_event, ctx) => {
		if (intent.choice === "off") return;
		let options = intent.choice;
		if (!options) {
			if (ctx.mode !== "tui" || !isHeadroomAutoStartEnabled(await readSettings().catch(() => undefined))) return;
			try {
				options = parseHeadroomArgs("wrap") as Wrap;
			} catch (error) {
				clear(ctx, "error");
				notify(ctx, `Headroom is enabled but startup options are invalid: ${error}`, "error");
				return;
			}
		}
		await wrap(ctx, options, false);
	});

	pi.on("session_shutdown", async (event, ctx) => {
		operation++;
		clear(ctx, "not_started");
		if (!SESSION_HANDOFF_REASONS.has(event.reason)) intent.choice = undefined;
	});
}

export default function (pi: ExtensionAPI): void {
	registerHeadroomExtension(pi);
}
