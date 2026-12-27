import { homedir } from "node:os";
import { resolve } from "node:path";
import { getAgentDir, SessionManager, SettingsManager, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { parseGitHubTarget } from "./helpers.ts";
import type { SessionMode } from "./launcher.ts";

export const modes = ["continue", "resume", "new"] as const;
const choices = ["Continue most recent session", "Choose a previous session", "Start a new session"];

export async function chooseSession(ctx: ExtensionCommandContext, path: string, explicit?: SessionMode): Promise<SessionMode | undefined> {
	if (explicit) return explicit;
	if (!ctx.hasUI) return "new";
	const configured = process.env.PI_CODING_AGENT_SESSION_DIR || SettingsManager.create(path, getAgentDir()).getSettings().sessionDir;
	const dir = configured ? resolve(path, configured.replace(/^~(?=\/|$)/, homedir())) : undefined;
	const sessions = await SessionManager.list(path, dir);
	if (!sessions.length) return "new";
	const selected = await ctx.ui.select("Open Pi session", choices);
	return selected ? modes[choices.indexOf(selected)] : undefined;
}

// Replace just the target token. Let Pi's own prompt-template parser handle the
// remaining argument boundaries, including a single quoted multiline argument.
export function parseHandoff(input: string) {
	const match = /^(\s*(?:["']\s*)?)([^\s"']+)/.exec(input);
	if (!match || !parseGitHubTarget(match[2]) || input.includes("\0")) throw new Error("Usage: /pac-lwot-worktree <issue-or-PR target> [context]");
	return { target: match[2], prompt: (url: string) => `/pac-lwot ${match[1]}${url}${input.slice(match[0].length)}` };
}
