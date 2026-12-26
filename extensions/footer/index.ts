import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { FooterHeadroomState, FooterProviderUsage } from "./helpers.ts";
import { formatProviderUsageStatus, formatTokens, renderFooterLines, sumUsageFromEntries } from "./helpers.ts";
import { HEADROOM_FOOTER_STATE_EVENT, parseHeadroomFooterState } from "../headroom/state.ts";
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
	const useNativeFooter = process.env.MYPAC_NATIVE_FOOTER === "1";
	let nativeUi: ExtensionUIContext | undefined;
	let latestUsage: FooterProviderUsage | null = null;
	let activeUsageProvider: ReturnType<typeof detectUsageProvider> = null;
	let tuiRef: { requestRender: () => void } | null = null;
	let refreshTimer: ReturnType<typeof setInterval> | null = null;
	let headroomState: FooterHeadroomState = { status: "not_started" };

	function stopRefreshTimer(): void {
		if (!refreshTimer) return;
		clearInterval(refreshTimer);
		refreshTimer = null;
	}

	function updateUsageDisplay(): void {
		if (nativeUi) {
			// Pi 1.12 sorts status keys alphabetically; keep quotas ahead of Headroom.
			nativeUi.setStatus("footer-quota", latestUsage
				? formatProviderUsageStatus(latestUsage, nativeUi.theme, pi.getThinkingLevel())
				: undefined);
		} else {
			tuiRef?.requestRender();
		}
	}

	function refreshUsage(modelProvider: string | undefined): void {
		const usageProvider = detectUsageProvider(modelProvider);
		if (!usageProvider || (nativeUi && activeUsageProvider !== usageProvider)) {
			latestUsage = null;
			updateUsageDisplay();
		}
		activeUsageProvider = usageProvider;
		refreshActiveUsage();
	}

	function refreshActiveUsage(): void {
		const usageProvider = activeUsageProvider;
		if (!usageProvider) return;
		const ui = nativeUi;
		fetchProviderUsage(usageProvider)
			.then((usage) => {
				if (activeUsageProvider !== usageProvider || nativeUi !== ui) return;
				latestUsage = usage;
				updateUsageDisplay();
			})
			.catch(() => {});
	}

	function startRefreshTimer(): void {
		stopRefreshTimer();
		if (!activeUsageProvider) return;
		refreshTimer = setInterval(refreshActiveUsage, USAGE_REFRESH_INTERVAL_MS);
	}

	function updateNativeHeadroomSavings(): void {
		if (!nativeUi) return;
		const { status, tokensSaved, compressionPercent } = headroomState;
		const parts: string[] = [];
		if (status === "working") {
			if (tokensSaved !== undefined) parts.push(formatTokens(tokensSaved));
			if (compressionPercent !== undefined) parts.push(`${Math.round(compressionPercent)}%`);
		}
		nativeUi.setStatus("headroom-savings", parts.length ? nativeUi.theme.fg("dim", parts.join("/")) : undefined);
	}

	if (useNativeFooter) {
		pi.events.on(HEADROOM_FOOTER_STATE_EVENT, (data) => {
			const state = parseHeadroomFooterState(data);
			if (!state) return;
			headroomState = state;
			updateNativeHeadroomSavings();
		});
		pi.on("session_shutdown", () => {
			stopRefreshTimer();
			activeUsageProvider = null;
			latestUsage = null;
			headroomState = { status: "not_started" };
			updateUsageDisplay();
			updateNativeHeadroomSavings();
			nativeUi = undefined;
		});
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;

		if (useNativeFooter) {
			nativeUi = ctx.ui;
			updateNativeHeadroomSavings();
			refreshUsage(ctx.model?.provider);
			startRefreshTimer();
			return;
		}

		ctx.ui.setFooter((tui, theme, footerData) => {
			tuiRef = tui;
			refreshUsage(ctx.model?.provider);
			startRefreshTimer();
			const unsubscribeBranch = footerData.onBranchChange(() => tui.requestRender());
			const unsubscribeHeadroom = pi.events.on(HEADROOM_FOOTER_STATE_EVENT, (data) => {
				const state = parseHeadroomFooterState(data);
				if (!state) return;
				headroomState = state;
				tui.requestRender();
			});

			return {
				dispose: () => {
					unsubscribeBranch();
					unsubscribeHeadroom();
					tuiRef = null;
					stopRefreshTimer();
				},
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

	pi.on("model_select", (event) => {
		if (useNativeFooter && !nativeUi) return;
		refreshUsage(event.model?.provider);
		startRefreshTimer();
	});
}
