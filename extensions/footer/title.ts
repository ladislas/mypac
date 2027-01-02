import type { ExtensionContext, ReadonlyFooterDataProvider, Theme } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";
import { projectColor, shortBranch, type Project } from "../../lib/project-display.ts";
import { formatSessionName } from "./helpers.ts";

function clean(text: string): string {
	return text.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " ").trim();
}

export function installTitle(
	terminal: Terminal,
	theme: Theme,
	project: Project,
	session: ExtensionContext["sessionManager"],
	footer: ReadonlyFooterDataProvider,
) {
	const resumed = session.getBranch().some(entry => entry.type === "message" && entry.message.role === "user");
	let activity = resumed ? "💬" : "🌱";
	let prompts = 0;
	let failed = false;
	let previous: string | undefined;
	const original = terminal.setTitle;

	function refresh() {
		const circle = projectColor(project.path, theme)?.circle;
		const prefix = [circle, clean(project.name), prompts ? "💬" : activity].filter(Boolean).join(" ");
		const branch = shortBranch(clean(footer.getGitBranch() ?? ""));
		const name = formatSessionName(clean(session.getSessionName() ?? ""));
		const title = [prefix, branch, name].filter(Boolean).join(" · ");
		if (previous === title) return;
		original.call(terminal, title);
		previous = title;
	}

	// Pi 1.12 writes its default after session_start and on session_info_changed
	// (not an extension event). Replace those writes before they reach the TTY.
	function setTitle(title: string) {
		if (title.startsWith("π - ")) return refresh();
		previous = undefined;
		original.call(terminal, title);
	}
	terminal.setTitle = setTitle;
	refresh();

	return {
		refresh,
		start() {
			failed = false;
			activity = "⏳";
			refresh();
		},
		beforeSettle(error: boolean) {
			failed = error;
		},
		settle(aborted: boolean) {
			activity = failed && !aborted ? "❌" : "💬";
			failed = false;
			refresh();
		},
		prompt(open: boolean) {
			prompts = Math.max(0, prompts + (open ? 1 : -1));
			refresh();
		},
		dispose() {
			if (terminal.setTitle === setTitle) terminal.setTitle = original;
		},
	};
}
