import { basename } from "node:path";
import type { ExtensionContext, ReadonlyFooterDataProvider, Theme } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";
import { projectColor, shortBranch, type Project } from "../../lib/project-display.ts";
import { formatSessionName } from "./helpers.ts";

function clean(text: string): string {
	return text.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " ").trim();
}

function titleName(name: string): string {
	// session-names saves free-form instructions in the same field as manual
	// names. Only the exact structured suffixes are safe to display verbatim.
	const workflow = /^(llat|lwot) - (.*)$/.exec(name);
	if (!workflow) return name;
	return /^(?:(?:issue|PR) )?#\d+$/i.test(workflow[2]) ? formatSessionName(name) : workflow[1];
}

// The terminal outlives the extension instance on /reload, not the Pi process.
const handoff = Symbol.for("mypac.footer.title");
type TitleTerminal = Terminal & { [handoff]?: { id: string; error: boolean; previous?: string } };

export function installTitle(
	terminal: TitleTerminal,
	theme: Theme,
	project: Project,
	session: ExtensionContext["sessionManager"],
	footer: ReadonlyFooterDataProvider,
	cwd: string,
	reload: boolean,
) {
	const id = session.getSessionId();
	const saved = reload && terminal[handoff]?.id === id ? terminal[handoff] : undefined;
	delete terminal[handoff];
	const resumed = session.getBranch().some(entry => entry.type === "message" && entry.message.role === "user");
	let activity = saved?.error ? "❌" : resumed ? "💬" : "🌱";
	let prompts = 0;
	let failed = false;
	let previous = saved?.previous;
	let disposed = false;
	const original = terminal.setTitle;

	function refresh() {
		if (disposed) return;
		const circle = projectColor(project.path, theme)?.circle;
		const prefix = [circle, clean(project.name), prompts ? "💬" : activity].filter(Boolean).join(" ");
		const branch = shortBranch(clean(footer.getGitBranch() ?? ""));
		const name = titleName(clean(session.getSessionName() ?? ""));
		const title = [prefix, branch, name].filter(Boolean).join(" · ");
		if (previous === title) return;
		original.call(terminal, title);
		previous = title;
	}

	// Pi 1.12 writes before extensions receive session_info_changed, after
	// session_start and synchronously after disposing the footer on UI reset.
	// An event-only correction would briefly expose the raw session name.
	function release() {
		if (terminal.setTitle === setTitle) terminal.setTitle = original;
	}
	function setTitle(title: string) {
		if (disposed) release();
		const name = session.getSessionName();
		if (title === `π - ${name ? name + " - " : ""}${basename(cwd)}`) return;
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
			if (disposed) return;
			disposed = true;
			terminal[handoff] = { id, error: activity === "❌", previous };
			// Cover only the rest of resetExtensionUI's synchronous call stack.
			queueMicrotask(release);
		},
	};
}
