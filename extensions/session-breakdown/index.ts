import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { analyzeSessionDirectory, DEFAULT_SESSION_ROOT, formatCompactBreakdownReport, formatLifetimeReport } from "./helpers.ts";

const command = "session-breakdown";

function isLegacyReport(message: AgentMessage): boolean {
	return message.role === "custom" && message.customType === command;
}

function showLocal(ctx: ExtensionContext, text: string): void {
	if (ctx.hasUI) ctx.ui.notify(text, "info");
	else process.stderr.write(`${text}\n`);
}

function cancelSummary(ctx: ExtensionContext) {
	try {
		showLocal(ctx, "Summary cancelled: it would include an old session breakdown. Start a fresh session or navigate without summarizing.");
	} catch {
		// Pi continues summarizing if the handler throws. Never let a failed warning bypass cancellation.
	}
	return { cancel: true };
}

export default function sessionBreakdownExtension(pi: ExtensionAPI): void {
	// Filter by type before Pi turns custom messages into ordinary user text.
	pi.on("context", ({ messages }) => {
		if (messages.some(isLegacyReport)) return { messages: messages.filter(message => !isLegacyReport(message)) };
	});

	// Pi 1.12 summarizes directly, bypassing context. Its summary hooks support
	// cancellation, not replacing the input list. Never mutate the saved branch.
	pi.on("session_before_compact", ({ preparation }, ctx) => {
		if (preparation.messagesToSummarize.some(isLegacyReport) || preparation.turnPrefixMessages.some(isLegacyReport)) {
			return cancelSummary(ctx);
		}
	});
	pi.on("session_before_tree", ({ preparation }, ctx) => {
		if (!preparation.userWantsSummary) return;
		const includesReport = preparation.entriesToSummarize.some(entry =>
			entry.type === "custom_message" ? entry.customType === command :
				entry.type === "message" && isLegacyReport(entry.message),
		);
		if (includesReport) return cancelSummary(ctx);
	});

	pi.registerCommand(command, {
		description: "Show local Pi session usage stats with cost-focused drill-downs",
		handler: async (args, ctx) => {
			const flags = new Set((args ?? "").split(/\s+/).filter(Boolean));
			const isLifetime = flags.has("lifetime");
			const color = !flags.has("--no-color");

			if (ctx.hasUI) ctx.ui.notify(isLifetime ? "Scanning all Pi sessions (no date limit)…" : "Scanning local Pi session stats…", "info");
			const report = await analyzeSessionDirectory({ root: DEFAULT_SESSION_ROOT, signal: ctx.signal, lifetime: isLifetime });
			if (report.aborted || ctx.signal?.aborted) {
				showLocal(ctx, "Session breakdown cancelled");
				return;
			}

			const content = isLifetime
				? formatLifetimeReport(report, { color })
				: formatCompactBreakdownReport(report, { color });
			showLocal(ctx, content);
		},
	});
}
