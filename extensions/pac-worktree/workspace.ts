import { basename, isAbsolute } from "node:path";
import { findWorktreeByBranch, parseWorktrunkList } from "./helpers.ts";
import type { Run } from "./github.ts";

const shortPath = 'worktree-path = "{{ repo_path }}.worktrees/{{ branch | sanitize }}"';

export async function listWorktrees(run: Run) {
	return parseWorktrunkList(await run("wt", ["list", "--format=json", "--config-set", "list.json-schema=1"]));
}

export async function localBranches(run: Run) {
	return new Set((await run("git", ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"])).trim().split("\n").filter(Boolean));
}

export async function checkBranch(run: Run, branch: string) {
	if (branch.startsWith("-") || branch === "HEAD" || branch === "@") throw new Error("Invalid branch name.");
	await run("git", ["check-ref-format", `refs/heads/${branch}`]);
}

export async function checkApprovals(run: Run) {
	const data = JSON.parse(await run("wt", ["config", "approvals", "list", "--format=json"])) as { state: string; commands: { template: string; approved: boolean }[] };
	if (!["approved", "no_commands", "approval_required"].includes(data.state) || !Array.isArray(data.commands)) throw new Error("Invalid Worktrunk approval state.");
	if (data.state === "approval_required" || data.commands.some((command) => command.approved !== true)) {
		throw new Error(`Project commands require your approval:\n${data.commands.filter((command) => !command.approved).map((command) => command.template).join("\n")}\nReview in your terminal with: wt config approvals list\nThen explicitly approve with: wt config approvals add\nRetry /pac-worktree after approval. No worktree was created.`);
	}
}

export async function fetchHead(run: Run, remote: string, branch: string) {
	await checkBranch(run, branch);
	const tracking = `refs/remotes/${remote}/${branch}`;
	await run("git", ["fetch", "--no-tags", "--no-recurse-submodules", "--refmap=", "--", remote, `refs/heads/${branch}:${tracking}`], 120_000);
	return tracking;
}

export async function prepareWorkspace(run: Run, branch: string, options: {
	fresh?: boolean;
	progress?: (label: string) => void;
	beforeSwitch?: () => Promise<{ base?: string; tracked?: boolean }>;
} = {}) {
	options.progress?.("Check branch and worktrees");
	await checkBranch(run, branch);
	const matches = (await listWorktrees(run)).filter((entry) => entry.branch === branch);
	if (matches.length > 1) throw new Error(`Multiple worktrees already use ${branch}. Use /pac-worktree open to choose by path.`);
	const [existing] = matches;
	if (existing) {
		if (options.fresh) throw new Error(`Scratch branch ${branch} already exists. Use /pac-worktree branch ${branch} to reopen it.`);
		if (!existing.path || !isAbsolute(existing.path)) throw new Error(`Worktree for ${branch} has no absolute path in wt list output.`);
		return { created: false, path: existing.path };
	}
	const local = (await localBranches(run)).has(branch);
	if (local && options.fresh) throw new Error(`Scratch branch ${branch} already exists. Use /pac-worktree branch ${branch} to reopen it.`);
	options.progress?.("Check setup hook approvals");
	await checkApprovals(run);
	if (!local && options.beforeSwitch) options.progress?.(options.fresh ? "Fetch latest default branch" : "Fetch and track published branch");
	const setup = !local ? await options.beforeSwitch?.() : undefined;
	const create = !local && !setup?.tracked;
	const short = options.fresh || /^[a-z0-9_-]+\/(?:feature|bugfix|release)\/[1-9]\d*$/i.test(branch);
	options.progress?.("Create worktree and run setup hooks");
	try {
		const switched = JSON.parse(await run("wt", ["switch", "--no-cd", "--format=json",
			...(short ? ["--config-set", shortPath] : []),
			...(create ? ["--create"] : []), ...(setup?.base ? ["--base", setup.base] : []), branch], 120_000)) as { action: string; branch: string; path: string; created_branch?: boolean };
		const entry = findWorktreeByBranch(await listWorktrees(run), branch);
		if (switched.branch !== branch || !entry?.path || !isAbsolute(entry.path) || switched.path !== entry.path) {
			throw new Error("Worktrunk did not report the same branch and path after switching.");
		}
		if (options.fresh && !switched.created_branch) throw new Error("Worktrunk did not create a fresh scratch branch.");
		if (short && switched.action === "created" && basename(entry.path) !== branch.replaceAll("/", "-")) throw new Error("Worktrunk did not use the requested short path.");
		return { created: switched.action === "created", path: entry.path };
	} catch (error) {
		throw new Error(`Could not prepare Worktrunk worktree for ${branch}. A worktree may remain; inspect wt list and retry /pac-worktree branch ${branch}.\n${error instanceof Error ? error.message : String(error)}`);
	}
}

export async function remoteStatus(run: Run, branch: string, published: string | undefined) {
	if (!published) return "Published head is unavailable; local branch left unchanged.";
	const tip = (await run("git", ["rev-parse", "--verify", `refs/heads/${branch}`])).trim();
	if (tip === published) return undefined;
	try {
		const counts = (await run("git", ["rev-list", "--left-right", "--count", `${tip}...${published}`])).trim().split(/\s+/);
		return `Local branch differs from published head (ahead ${counts[0]}, behind ${counts[1]}); left unchanged.`;
	} catch {
		return `Local branch differs from published head ${published.slice(0, 12)} (remote history not available locally); left unchanged.`;
	}
}
