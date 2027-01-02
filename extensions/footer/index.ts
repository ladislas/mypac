import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installTitle } from "./title.ts";
import { resolveProject } from "../../lib/project-display.ts";
import { renderFooterLines, sumUsageFromEntries, type FooterProviderUsage } from "./helpers.ts";
import { HEADROOM_FOOTER_STATE_EVENT, parseHeadroomFooterState, type HeadroomFooterState } from "../headroom/state.ts";
import { codexUsage, detectUsageProvider, fetchProviderUsage } from "./usage.ts";

type ManagedState = { label: string; usage?: () => Promise<unknown> };
type ManagedProvider = { mypacCodexState?(): ManagedState; mypacHeadroomAllows?(provider: string): boolean };

const USAGE_REFRESH_INTERVAL_MS = 5 * 60_000;

function isUsingSubscription(ctx: any): boolean {
	if (!ctx.model) return false;
	try {
		return Boolean(ctx.modelRegistry.isUsingOAuth(ctx.model));
	} catch {
		return false;
	}
}

export default function (pi: ExtensionAPI) {
	let activeFooter: { title: ReturnType<typeof installTitle>; selectProvider: (modelProvider: string | undefined) => void; dispose: () => void } | undefined;
	let headroomState: HeadroomFooterState = { status: "not_started" };

	pi.on("session_start", (event, ctx) => {
		if (ctx.mode !== "tui") return;

		ctx.ui.setFooter((tui, theme, footerData) => {
			const cwd = ctx.sessionManager.getCwd();
			const project = resolveProject(cwd);
			let latestUsage: FooterProviderUsage | null = null;
			let usageProvider: ReturnType<typeof detectUsageProvider> = null;
			let refreshTimer: ReturnType<typeof setInterval> | undefined;
			let requestId = 0;
			let managed: ManagedState | undefined;

			function account(): ManagedState | undefined {
				const provider = ctx.modelRegistry.getRegisteredNativeProvider?.("openai-codex") as ManagedProvider | undefined;
				if (usageProvider !== "codex" && provider?.mypacHeadroomAllows?.(ctx.model?.provider ?? "") !== false) return;
				return provider?.mypacCodexState?.() ?? (process.env.MYPAC_MANAGED_CODEX === "1" ? { label: "blocked" } : undefined);
			}

			function refreshUsage(): void {
				const id = ++requestId;
				const next = account();
				if (next?.label !== managed?.label || next?.usage !== managed?.usage) {
					latestUsage = null;
					managed = next;
					tui.requestRender();
				}
				if (!usageProvider || (managed && !managed.usage)) return;
				const request = managed?.usage
					? managed.usage().then(codexUsage).catch(() => null)
					: fetchProviderUsage(usageProvider);
				request
					.then((usage) => {
						if (id !== requestId) return;
						managed = account();
						latestUsage = managed?.label === next?.label && managed?.usage === next?.usage ? usage : null;
						tui.requestRender();
					})
					.catch(() => {});
			}

			function selectProvider(modelProvider: string | undefined): void {
				const nextProvider = detectUsageProvider(modelProvider);
				if (nextProvider !== usageProvider) {
					usageProvider = nextProvider;
					latestUsage = null;
					tui.requestRender();
				}
				clearInterval(refreshTimer);
				refreshUsage();
				refreshTimer = usageProvider ? setInterval(refreshUsage, USAGE_REFRESH_INTERVAL_MS) : undefined;
			}

			const unsubscribeCodex = pi.events.on("mypac:codex-changed", () => {
				if (usageProvider !== "codex" && !managed && !account()) return;
				latestUsage = null;
				refreshUsage();
				tui.requestRender();
			});
			const title = installTitle(tui.terminal, theme, project, ctx.sessionManager, footerData, cwd, event.reason === "reload");
			const unsubscribeBranch = footerData.onBranchChange(() => {
				title.refresh();
				tui.requestRender();
			});
			const unsubscribeHeadroom = pi.events.on(HEADROOM_FOOTER_STATE_EVENT, (data) => {
				const state = parseHeadroomFooterState(data);
				if (!state) return;
				headroomState = state;
				tui.requestRender();
			});

			function dispose(): void {
				if (activeFooter?.dispose !== dispose) return;
				activeFooter = undefined;
				requestId++;
				clearInterval(refreshTimer);
				unsubscribeBranch();
				unsubscribeHeadroom();
				unsubscribeCodex();
			}

			activeFooter = { title, selectProvider, dispose };
			selectProvider(ctx.model?.provider);
			return {
				dispose() {
					title.dispose();
					dispose();
				},
				invalidate: title.refresh,
				render(width: number): string[] {
					return renderFooterLines(
						{
							project,
							branch: footerData.getGitBranch(),
							sessionId: ctx.sessionManager.getSessionId(),
							sessionName: ctx.sessionManager.getSessionName(),
							usage: sumUsageFromEntries(ctx.sessionManager.getEntries()),
							usingSubscription: managed ? !!managed.usage : isUsingSubscription(ctx),
							model: ctx.model,
							thinkingLevel: pi.getThinkingLevel(),
							contextUsage: ctx.getContextUsage(),
							providerUsage: managed ? { provider: `Codex: ${managed.label}`, windows: latestUsage?.windows ?? [] } : latestUsage,
							headroomState,
						},
						width,
						theme,
					);
				},
			};
		});
	});

	pi.on("session_info_changed", () => activeFooter?.title.refresh());
	pi.on("agent_start", () => activeFooter?.title.start());
	pi.on("agent_before_settle", event => activeFooter?.title.beforeSettle(event.outcome === "error"));
	pi.on("agent_settled", event => activeFooter?.title.settle(event.aborted));
	pi.on("ui_prompt_start", () => activeFooter?.title.prompt(true));
	pi.on("ui_prompt_end", () => activeFooter?.title.prompt(false));
	pi.on("model_select", (event) => activeFooter?.selectProvider(event.model?.provider));
	pi.on("session_shutdown", () => activeFooter?.dispose());
}
