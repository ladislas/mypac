import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { promises as fs } from "node:fs";
import path from "node:path";
import { buildProviderOverrides, formatStatus, getInstallGuidance, parseHeadroomArgs, type HeadroomOptions } from "./helpers.ts";
import { HeadroomProxyManager } from "./proxy.ts";
import { getProcessHeadroomRuntime, HeadroomRuntime, type CreateHeadroomProxy, type HeadroomProxy } from "./runtime.ts";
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
type HeadroomContext = Pick<ExtensionContext, "mode" | "hasUI" | "ui" | "model" | "modelRegistry">;
interface HeadroomExtensionOptions {
	readGlobalSettings?: () => Promise<unknown>;
}
type HeadroomStatus = "enabled" | "disabled" | "starting" | "error" | "routing_pending" | "bypassed";
type CreateProxy = (options: HeadroomOptions) => HeadroomProxy;

function createManagedProxy(options: HeadroomOptions): HeadroomProxyManager {
	return new HeadroomProxyManager({ binary: options.binary, port: options.port, mode: options.mode });
}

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
	createProxy: CreateProxy = createManagedProxy,
	runtime: HeadroomRuntime = getProcessHeadroomRuntime(createProxy as CreateHeadroomProxy),
	extensionOptions: HeadroomExtensionOptions = {},
): void {
	runtime.setCreateProxy(createProxy as CreateHeadroomProxy);
	const readSettings = extensionOptions.readGlobalSettings ?? readGlobalSettings;
	const registrations = new Map<string, NonNullable<ReturnType<Registry["getRegisteredProviderConfig"]>>>();
	let routingRevision = 0;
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

	async function checkBashExclusion(ctx: HeadroomContext, proxy: HeadroomProxy): Promise<void> {
		const health = await proxy.health().catch(() => undefined) as { config?: { exclude_tools?: unknown } } | undefined;
		const tools = health?.config?.exclude_tools;
		if (!Array.isArray(tools) || !tools.includes("bash")) {
			notify(ctx, "Codex workaround not fully active: the proxy did not confirm that bash is excluded from lossy compression.", "warning");
		}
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
		if (!runtime.isEnabled) return "disabled";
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

	function applyProviderOverrides(port: number, registry: Registry): void {
		for (const { provider, config } of buildProviderOverrides(port)) {
			if (registry.getRegisteredNativeProvider(provider)
				|| (registry.getRegisteredProviderConfig(provider) && !owns(registry, provider))
				|| managedCodex(registry)?.mypacHeadroomAllows?.(provider) === false) {
				removeOverride(registry, provider);
				continue;
			}
			pi.registerProvider(provider, config);
			// Pi merges overrides into a new config object. Its identity detects later takeovers.
			const effective = registry.getRegisteredProviderConfig(provider);
			if (effective) registrations.set(provider, effective);
		}
	}

	function removeProviderOverrides(registry: Registry): void {
		for (const provider of registrations.keys()) removeOverride(registry, provider);
	}

	function isMissingBinaryError(error: Error): boolean {
		return (error as NodeJS.ErrnoException).code === "ENOENT";
	}

	function isSamePortReconfiguration(options: HeadroomOptions): boolean {
		return Boolean(
			runtime.isEnabled
				&& runtime.activeOptions
				&& runtime.activeOptions.port === options.port
				&& (runtime.activeOptions.mode !== options.mode || runtime.activeOptions.binary !== options.binary),
		);
	}

	function extractCurrentSessionHeadroomSavings(stats: unknown): Pick<HeadroomFooterState, "tokensSaved" | "compressionPercent"> {
		const currentStats = extractHeadroomStatsSnapshot(stats);
		if (currentStats && (!sessionBaselineStats || didHeadroomStatsCountersReset(currentStats, sessionBaselineStats))) {
			sessionBaselineStats = currentStats;
		}
		return extractSessionHeadroomSavings(stats, sessionBaselineStats);
	}

	async function refreshHeadroomStats(ctx: Pick<HeadroomContext, "model" | "modelRegistry">, status: "working" | "error" = lastFooterStatus === "error" ? "error" : "working"): Promise<void> {
		const proxy = runtime.activeProxy;
		const routing = routingState(ctx);
		if (!proxy || routing === "disabled") return;
		if (routing !== "enabled") {
			publishFooterState({ status: routing });
			return;
		}
		const revision = routingRevision;
		const stats = await proxy.stats().catch(() => undefined);
		if (revision !== routingRevision || proxy !== runtime.activeProxy || routingState(ctx) !== "enabled") return;
		publishFooterState(stats ? { status, ...extractCurrentSessionHeadroomSavings(stats) } : { status });
	}

	async function reselectForRouting(ctx: HeadroomContext) {
		pendingReselection = !(await reselectCurrentModel(ctx));
		routingRevision++;
		const routing = routingState(ctx);
		setStatus(ctx, routing);
		return routing;
	}

	async function restoreProviderOverridesAfterFailure(ctx: HeadroomContext): Promise<void> {
		try {
			if (runtime.isEnabled && runtime.activeOptions) {
				applyProviderOverrides(runtime.activeOptions.port, ctx.modelRegistry);
			} else {
				removeProviderOverrides(ctx.modelRegistry);
			}
		} catch (error) {
			const failureDetail = error instanceof Error ? error.message : String(error);
			notify(ctx, `Failed to restore Headroom routing: ${failureDetail}`, "error");
		}
	}

	async function handleWrap(options: HeadroomOptions, ctx: CommandContext): Promise<void> {
		setStatus(ctx, "starting");
		notify(ctx, `Starting Headroom proxy on port ${options.port}...`, "info");
		setWorkingMessage(ctx, "Starting Headroom proxy...");
		try {
			await ctx.waitForIdle();

			if (isSamePortReconfiguration(options)) {
				notify(ctx, "Headroom is already enabled on this port with different mode or binary settings; run `/headroom stop` first or choose a different port.", "error");
				setStatus(ctx, routingState(ctx));
				return;
			}

			const attempt = runtime.prepareWrap(options);
			const result = await attempt.proxy.ensureRunning((message) => {
				if (ctx.hasUI) {
					ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("dim", `⏳ ${message}`));
					setWorkingMessage(ctx, message);
				}
			});

			if (!result.ok) {
				await runtime.abandonFailedWrap(attempt);
				const keepExistingRouting = runtime.isEnabled && attempt.shouldReplaceProxy;
				if (!keepExistingRouting) {
					removeProviderOverrides(ctx.modelRegistry);
					await runtime.clearRoutingState();
					publishFooterState({ status: "not_started" });
					await reselectCurrentModel(ctx);
				}
				setStatus(ctx, keepExistingRouting ? routingState(ctx) : "error");
				if (!keepExistingRouting) publishFooterState({ status: "error" });
				const message = isMissingBinaryError(result.error)
					? getInstallGuidance(options.binary)
					: `Failed to start Headroom proxy: ${result.error.message}`;
				notify(ctx, message, "error");
				return;
			}

			try {
				applyProviderOverrides(options.port, ctx.modelRegistry);
				await runtime.commitWrap(options, attempt);
			} catch (error) {
				await runtime.abandonFailedWrap(attempt);
				await restoreProviderOverridesAfterFailure(ctx);
				const failureDetail = error instanceof Error ? error.message : String(error);
				notify(ctx, `Failed to register Headroom routing: ${failureDetail}`, "error");
				setStatus(ctx, runtime.isEnabled ? routingState(ctx) : "error");
				return;
			}
			sessionBaselineStats = null;
			const routing = await reselectForRouting(ctx);
			const label = routing === "routing_pending" ? "pending model switch" : routing;
			const details = [
				`Headroom ${label} on ${attempt.proxy.baseUrl}`,
				routingDetails(ctx),
				`Proxy: ${result.managed ? "managed by this Pi session" : "externally detected"}`,
			];
			notify(ctx, details.join("\n"), routing === "routing_pending" ? "warning" : "info");
			await refreshHeadroomStats(ctx, "working");
			await checkBashExclusion(ctx, attempt.proxy);
		} finally {
			setWorkingMessage(ctx, undefined);
		}
	}

	async function handleStop(ctx: CommandContext): Promise<void> {
		await ctx.waitForIdle();
		const wasEnabled = runtime.isEnabled;
		routingRevision++;
		pendingReselection = false;
		removeProviderOverrides(ctx.modelRegistry);
		sessionBaselineStats = null;
		publishFooterState({ status: "not_started" });
		await runtime.stop();
		if (wasEnabled) await reselectCurrentModel(ctx);
		setStatus(ctx, "disabled");
		if (wasEnabled) notify(ctx, "Headroom disabled; provider routing restored.", "info");
	}

	async function handleStatus(options: HeadroomOptions, ctx: CommandContext): Promise<void> {
		const revision = routingRevision;
		const proxy = runtime.activeProxy ?? createProxy(options);
		const [health, proxyStats] = await Promise.all([
			proxy.health().catch(() => undefined),
			proxy.stats().catch(() => undefined),
		]);
		if (revision !== routingRevision) return;
		const routing = routingState(ctx);
		const stats = routing === "enabled" || routing === "disabled" ? proxyStats : undefined;
		if (routing === "bypassed" || routing === "routing_pending") {
			publishFooterState({ status: routing });
		} else if (routing === "enabled" && proxy === runtime.activeProxy) {
			const nextFooterStatus = health ? "working" : "error";
			publishFooterState(stats ? { status: nextFooterStatus, ...extractCurrentSessionHeadroomSavings(stats) } : { status: nextFooterStatus });
		}
		notify(
			ctx,
			formatStatus({
				routing,
				managed: proxy.isManaged,
				baseUrl: proxy.baseUrl,
				health,
				stats,
			}) + "\n" + routingDetails(ctx),
			health ? "info" : "warning",
		);
	}

	async function handleAutoStart(ctx: ExtensionContext): Promise<void> {
		if (ctx.mode !== "tui" || runtime.isEnabled) return;
		let settings: unknown;
		try {
			settings = await readSettings();
		} catch {
			return;
		}
		if (!isHeadroomAutoStartEnabled(settings)) return;

		let options: HeadroomOptions;
		try {
			options = parseHeadroomArgs("wrap");
		} catch (error) {
			const failureDetail = error instanceof Error ? error.message : String(error);
			setStatus(ctx, "error");
			publishFooterState({ status: "error" });
			notify(ctx, `Headroom is enabled but startup options are invalid: ${failureDetail}`, "error");
			return;
		}
		setStatus(ctx, "starting");
		const attempt = runtime.prepareWrap(options);
		const result = await attempt.proxy.ensureRunning((message) => {
			if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("dim", `⏳ ${message}`));
		});

		if (!result.ok) {
			await runtime.abandonFailedWrap(attempt);
			removeProviderOverrides(ctx.modelRegistry);
			await runtime.clearRoutingState();
			setStatus(ctx, "error");
			publishFooterState({ status: "error" });
			const message = isMissingBinaryError(result.error)
				? `Headroom is enabled but the \`${options.binary}\` binary was not found. Install it or set headroom.enabled to false.`
				: `Headroom is enabled but failed to start: ${result.error.message}`;
			notify(ctx, message, "error");
			return;
		}

		try {
			applyProviderOverrides(options.port, ctx.modelRegistry);
			await runtime.commitWrap(options, attempt);
		} catch (error) {
			await runtime.abandonFailedWrap(attempt);
			removeProviderOverrides(ctx.modelRegistry);
			await runtime.clearRoutingState();
			setStatus(ctx, "error");
			publishFooterState({ status: "error" });
			const failureDetail = error instanceof Error ? error.message : String(error);
			notify(ctx, `Headroom is enabled but failed to register routing: ${failureDetail}`, "error");
			return;
		}

		await checkBashExclusion(ctx, attempt.proxy);
		sessionBaselineStats = null;
		await reselectForRouting(ctx);
		await refreshHeadroomStats(ctx, "working");
	}

	pi.registerCommand("headroom", {
		description: "Route Pi providers through Headroom. Usage: /headroom wrap|stop|status [--port <port>] [--mode token|cache] [--bin <headroom>]",
		handler: async (args, ctx) => {
			let options: HeadroomOptions;
			try {
				options = parseHeadroomArgs(args);
			} catch (error) {
				notify(ctx, error instanceof Error ? error.message : String(error), "error");
				return;
			}

			if (options.action === "wrap") {
				await handleWrap(options, ctx);
				return;
			}
			if (options.action === "stop") {
				await handleStop(ctx);
				return;
			}
			await handleStatus(options, ctx);
		},
	});

	pi.on("model_select", async (event, ctx) => {
		if (!runtime.isEnabled) return;
		routingRevision++;
		pendingReselection = false;
		const selection = { model: event.model, modelRegistry: ctx.modelRegistry };
		const routing = routingState(selection);
		setStatus(ctx, routing);
		if (routing === "enabled" && lastFooterStatus !== "working") publishFooterState({ status: "working" });
		await refreshHeadroomStats(selection, "working");
	});

	pi.on("turn_end", async (_event, ctx) => {
		await refreshHeadroomStats(ctx);
	});

	pi.on("session_start", async (_event, ctx) => {
		if (!runtime.isEnabled) {
			await handleAutoStart(ctx);
			return;
		}
		if (!runtime.activeOptions || !runtime.activeProxy) return;
		try {
			applyProviderOverrides(runtime.activeOptions.port, ctx.modelRegistry);
			await reselectForRouting(ctx);
			await refreshHeadroomStats(ctx, "working");
			await checkBashExclusion(ctx, runtime.activeProxy);
		} catch (error) {
			const failureDetail = error instanceof Error ? error.message : String(error);
			notify(ctx, `Failed to restore Headroom routing: ${failureDetail}`, "error");
			setStatus(ctx, "error");
			publishFooterState({ status: "error" });
		}
	});

	pi.on("session_shutdown", async (event, ctx) => {
		routingRevision++;
		pendingReselection = false;
		removeProviderOverrides(ctx.modelRegistry);
		publishFooterState({ status: "not_started" });
		if (SESSION_HANDOFF_REASONS.has(event?.reason)) return;
		await runtime.stop();
	});
}

export default function (pi: ExtensionAPI): void {
	registerHeadroomExtension(pi);
}
