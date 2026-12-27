import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { shellQuote } from "./helpers.ts";

// Dynamic values travel in argv, never in AppleScript source or simulated typing.
const itermScript = `on run argv
	set launchCommand to item 1 of argv
	tell application "iTerm2"
		create window with default profile command launchCommand
	end tell
end run`;

export type SessionMode = "continue" | "resume" | "new";
export type Launch = { mode: SessionMode; draft?: string; submit?: { prompt: string; extension: string } };

// The sentinel preserves trailing newlines through command substitution. Dynamic
// arguments are never part of the shell script; encoding keeps recovery one line.
const shellScript = 'decode() { printf %s "$1" | base64 -d && printf .; }; dir=$(decode "$1") && cd -- "${dir%.}" || exit; if [ "$2" != - ]; then ext=$(decode "$2") || exit; shift 2; exec "$@" --extension "${ext%.}"; fi; shift 2; exec "$@"';
const encode = (value: string) => Buffer.from(value).toString("base64");

export function buildLaunchCommand(path: string, launch: Launch, manual = false): string {
	const submit = launch.mode === "new" ? launch.submit : undefined;
	const draft = launch.mode === "new" && !submit ? launch.draft : undefined;
	const args = [shellScript, "pac-worktree", encode(path), submit ? encode(submit.extension) : "-"];
	if (submit) args.push("env", `PAC_WORKTREE_SUBMIT=${encode(submit.prompt)}`);
	else if (draft) args.push("env", `PAC_WORKTREE_DRAFT_ISSUE=${draft}`);
	args.push("pi");
	if (launch.mode !== "new") args.push(`--${launch.mode}`);
	return `${manual ? "/bin/sh -c" : "/bin/zsh -ilc"} ${args.map(shellQuote).join(" ")}`;
}

export async function launchPi(
	pi: ExtensionAPI,
	path: string,
	launch: Launch,
	runtime: { platform: string; env: NodeJS.ProcessEnv } = { platform: process.platform, env: process.env },
): Promise<{ ok: true } | { ok: false; error: string }> {
	if (runtime.platform !== "darwin" || !(runtime.env.TERM_PROGRAM === "iTerm.app" || runtime.env.ITERM_SESSION_ID)) {
		return { ok: false, error: "Automatic launch requires macOS and an iTerm session." };
	}
	try {
		const result = await pi.exec("/usr/bin/osascript", ["-e", itermScript, "--", buildLaunchCommand(path, launch)], { timeout: 30_000 });
		if (result.code !== 0) return { ok: false, error: result.stderr.trim() || result.stdout.trim() || `osascript exited ${result.code}` };
		return { ok: true };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}
