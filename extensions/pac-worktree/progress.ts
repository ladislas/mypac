import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text, replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";

const entryType = "pac-worktree-result";
const icons = { success: "✓", warning: "!", error: "✗", info: "–" } as const;
type Tone = keyof typeof icons;
type Result = { tone: Tone; title: string; detail?: string };
const clean = (text: string) => text.split("\n").map((line) => replaceControlCharacters(stripTerminalSequences(line))).join("\n");

export function registerWorktreeResult(pi: ExtensionAPI) {
	pi.registerEntryRenderer<Result>(entryType, (entry, _options, theme) => {
		const data = entry.data;
		if (!data || typeof data.title !== "string" || !Object.hasOwn(icons, data.tone)) return;
		const icon = theme.fg(data.tone === "info" ? "text" : data.tone, icons[data.tone]);
		const title = theme.fg("text", theme.bold(data.title));
		return new Text([`${icon} ${title}`, data.detail && theme.fg("text", data.detail)].filter(Boolean).join("\n"), 1, 0);
	});
}

export function worktreeProgress(pi: ExtensionAPI, ctx: ExtensionContext) {
	const tui = ctx.mode === "tui";
	const key = `${entryType}-${randomUUID()}`;
	const steps: string[] = [];
	return {
		step(label: string) {
			steps.push(label);
			if (!tui) return;
			ctx.ui.setWidget(key, (_tui, theme) => {
				const recent = steps.slice(-3);
				return new Text(recent.map((step, index) => {
					const active = index === recent.length - 1;
					return active
						? `${theme.fg("text", "●")} ${theme.fg("text", theme.bold(step))}…`
						: `${theme.fg("success", "✓")} ${theme.fg("text", step)}`;
				}).join("\n"), 1, 0);
			});
		},
		finish(tone: Tone, title: string, detail?: string) {
			const result: Result = { tone, title: clean(title), detail: detail ? clean(detail) : undefined };
			if (tui) pi.appendEntry(entryType, result);
			else ctx.ui.notify([result.title, result.detail].filter(Boolean).join("\n"), tone === "success" ? "info" : tone);
		},
		failedStep: () => steps.at(-1),
		clear() { if (tui && steps.length) ctx.ui.setWidget(key, undefined); },
	};
}

export type WorktreeProgress = ReturnType<typeof worktreeProgress>;
