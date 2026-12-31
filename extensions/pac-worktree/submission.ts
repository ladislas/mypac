import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { worktreePolicy } from "../codex/boundary.ts";
import { parseGitHubTarget } from "./helpers.ts";
import { parseHandoff } from "./sessions.ts";

const lifetime = 5 * 60_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function directory(workspace: string) {
	const uid = process.getuid?.();
	if (uid === undefined) throw new Error("Private worktree handoffs require a user ID.");
	const dir = join(realpathSync(tmpdir()), `pac-worktree-${uid}`);
	if (dir === workspace || dir.startsWith(workspace + sep)) throw new Error("Worktree handoffs must be stored outside the workspace.");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stat = lstatSync(dir);
	if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077)) throw new Error("Unsafe worktree handoff directory.");
	return dir;
}

function readSubmission(path: string): { workspace: string; prompt: string; expiresAt: number; policy?: string | null } | undefined {
	const stat = lstatSync(path);
	if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) return;
	const data = JSON.parse(readFileSync(path, "utf8"));
	if (data?.policy != null && typeof data.policy !== "string") return;
	if (Number.isSafeInteger(data?.expiresAt) && typeof data.workspace === "string" && typeof data.prompt === "string") return data;
}

export function createSubmission(workspace: string, prompt: string, manager: ExtensionContext["sessionManager"]): string {
	const cwd = realpathSync(workspace);
	const dir = directory(cwd);
	for (const name of readdirSync(dir)) {
		if (!uuid.test(name.replace(/\.claimed$/, ""))) continue;
		const path = join(dir, name);
		try {
			const data = readSubmission(path);
			if (data && data.expiresAt <= Date.now()) unlinkSync(path);
		} catch { /* Another process may be writing or consuming this file. */ }
	}
	const id = randomUUID();
	const data = { workspace: cwd, prompt, policy: worktreePolicy(manager), expiresAt: Date.now() + lifetime };
	writeFileSync(join(dir, id), JSON.stringify(data), { flag: "wx", mode: 0o600 });
	return id;
}

export function consumeSubmission(id: string, cwd: string, manager: ExtensionContext["sessionManager"]): string | false | undefined {
	if (!uuid.test(id)) return;
	try {
		const workspace = realpathSync(cwd);
		const path = join(directory(workspace), id);
		const data = readSubmission(path);
		if (!data || data.workspace !== workspace || !data.prompt.startsWith("/pac-lwot ")) return;
		const { target } = parseHandoff(data.prompt.slice("/pac-lwot ".length));
		if (parseGitHubTarget(target)?.kind !== "url") return;
		// Pre-policy handoffs are eligible for expiry cleanup only.
		if (data.policy === undefined) return;
		if (data.policy !== null) {
			try {
				if (data.policy !== worktreePolicy(manager, true)) return false;
			} catch { return false; }
		}
		const remaining = data.expiresAt - Date.now();
		if (remaining <= 0 || remaining > lifetime) return;
		// Concurrent unlinks can both report success on macOS. Rename elects one sender.
		const claimed = `${path}.claimed`;
		renameSync(path, claimed);
		unlinkSync(claimed);
		return data.prompt;
	} catch { return; }
}
