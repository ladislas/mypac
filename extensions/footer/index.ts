import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
	let activeFooter: { selectProvider: (modelProvider: string | undefined) => void; dispose: () => void } | undefined;
	let headroomState: HeadroomFooterState = { status: "not_started" };

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;

		ctx.ui.setFooter((tui, theme, footerData) => {
			const project = resolveProject(ctx.sessionManager.getCwd());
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
			const unsubscribeBranch = footerData.onBranchChange(() => tui.requestRender());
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

			activeFooter = { selectProvider, dispose };
			selectProvider(ctx.model?.provider);
			return {
				dispose,
				invalidate() {},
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

	pi.on("model_select", (event) => activeFooter?.selectProvider(event.model?.provider));
	pi.on("session_shutdown", () => activeFooter?.dispose());
}
