import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { renderFooterLines, sumUsageFromEntries, type FooterProviderUsage } from "./helpers.ts";
import { HEADROOM_FOOTER_STATE_EVENT, parseHeadroomFooterState, type HeadroomFooterState } from "../headroom/state.ts";
import { detectUsageProvider, fetchProviderUsage } from "./usage.ts";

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
			let latestUsage: FooterProviderUsage | null = null;
			let usageProvider: ReturnType<typeof detectUsageProvider> = null;
			let refreshTimer: ReturnType<typeof setInterval> | undefined;
			let requestId = 0;

			function refreshUsage(): void {
				const id = ++requestId;
				if (!usageProvider) return;
				fetchProviderUsage(usageProvider)
					.then((usage) => {
						if (id !== requestId) return;
						latestUsage = usage;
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
			}

			activeFooter = { selectProvider, dispose };
			selectProvider(ctx.model?.provider);
			return {
				dispose,
				invalidate() {},
				render(width: number): string[] {
					return renderFooterLines(
						{
							cwd: ctx.sessionManager.getCwd(),
							branch: footerData.getGitBranch(),
							sessionId: ctx.sessionManager.getSessionId(),
							sessionName: ctx.sessionManager.getSessionName(),
							usage: sumUsageFromEntries(ctx.sessionManager.getEntries()),
							usingSubscription: isUsingSubscription(ctx),
							model: ctx.model,
							thinkingLevel: pi.getThinkingLevel(),
							contextUsage: ctx.getContextUsage(),
							providerUsage: latestUsage,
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
