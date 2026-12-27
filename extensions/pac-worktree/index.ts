import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { githubRemotes, issueAssociations, preferredRemote, remoteHeads, resolveTarget, runner, sameRepo, verifyPushRemote, type Run } from "./github.ts";
import { buildIssueBranch, formatCurrentWorktreeStatus, formatDirtyState, formatRelation, formatWorktreeList, matchesIssueBranch, parseGitHubTarget, type BranchType } from "./helpers.ts";
import { buildLaunchCommand, launchPi, type Launch, type SessionMode } from "./launcher.ts";
import { chooseSession, modes, parseHandoff } from "./sessions.ts";
import { fetchHead, listWorktrees, localBranches, prepareWorkspace, remoteStatus } from "./workspace.ts";

const usage = "Usage: /pac-worktree <issue-or-PR number/URL> [--type feature|bugfix|release], pr <target>, scratch [short-name], branch <name>, open, list, status. Reopen with --continue, --resume, or --new.";
const commands = ["pr ", "scratch ", "branch ", "open", "list", "status"];
const types = ["feature", "bugfix", "release"] as const;

export default function pacWorktreeExtension(pi: ExtensionAPI): void {
	pi.on("session_start", (event, ctx) => {
		const draft = process.env.PAC_WORKTREE_DRAFT_ISSUE;
		const submit = process.env.PAC_WORKTREE_SUBMIT;
		delete process.env.PAC_WORKTREE_DRAFT_ISSUE;
		delete process.env.PAC_WORKTREE_SUBMIT;
		if (event.reason !== "startup" || ctx.mode !== "tui") return;
		if (submit) {
			const prompt = Buffer.from(submit, "base64").toString();
			const available = pi.getCommands().filter(({ name }) => name === "pac-lwot");
			if (ctx.sessionManager.getBranch().some(({ type }) => type === "message") || !prompt.startsWith("/pac-lwot ") || available.length !== 1 || available[0].source !== "prompt") {
				ctx.ui.notify("One-go launch stopped: expected a fresh session with one /pac-lwot prompt template. Nothing was submitted.", "error");
				return;
			}
			pi.sendUserMessage(prompt, { expandPromptTemplates: true });
		} else if (draft && parseGitHubTarget(draft)?.kind === "url") ctx.ui.setEditorText(`/pac-lwot ${draft}`);
	});
	const handler = (oneGo: boolean) => async (args: string, ctx: ExtensionCommandContext) => {
		try { await runCommand(pi, args, ctx, oneGo); }
		catch (error) { ctx.ui.notify(`Worktree operation failed: ${error instanceof Error ? error.message : String(error)}`, "error"); }
	};
	pi.registerCommand("pac-worktree", {
		description: usage.replace("Usage: /pac-worktree ", "Open a parallel Pi workspace: "),
		getArgumentCompletions: (prefix) => {
			const [command, arg] = prefix.trim().split(/\s+/);
			const target = parseGitHubTarget(command ?? "");
			const issue = target && (target.kind === "number" || target.resource === "issues");
			const base = command === "branch" || command === "pr" ? arg && `${command} ${arg}` : command === "open" || target ? command : undefined;
			const options = [...commands];
			if (base && prefix.startsWith(`${base} `)) options.push(...modes.map((mode) => `${base} --${mode}`));
			if (issue && prefix.startsWith(`${command} `)) {
				options.push(`${command} --type `, ...types.map((type) => `${command} --type ${type}`));
			}
			const items = options.filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value }));
			return items.length ? items : null;
		},
		handler: handler(false),
	});
	pi.registerCommand("pac-lwot-worktree", {
		description: "Open a fresh issue or PR workspace and submit /pac-lwot with the supplied context",
		handler: handler(true),
	});
}

async function runCommand(pi: ExtensionAPI, args: string, ctx: ExtensionCommandContext, oneGo: boolean) {
	const run = runner(pi, ctx.cwd);
	const handoff = oneGo ? parseHandoff(args) : undefined;
	let input = handoff?.target ?? args.trim();
	if (!input) {
		if (!ctx.hasUI) { ctx.ui.notify(usage, "info"); return; }
		const choice = await ctx.ui.select("Pac worktree", ["Issue", "PR", "Scratch", "Branch", "Open", "List", "Status"]);
		if (!choice) return;
		input = choice.toLowerCase();
		if (["Issue", "PR", "Scratch", "Branch"].includes(choice)) {
			const value = await ctx.ui.input({ Issue: "Issue number or GitHub URL", PR: "PR number or GitHub URL", Scratch: "Scratch name (blank generates one)", Branch: "Branch name" }[choice]!);
			if (value === undefined || (choice !== "Scratch" && !value.trim())) return;
			input = choice === "Issue" ? value.trim() : `${input} ${value.trim()}`.trim();
		}
	}
	const tokens = input.split(/\s+/);
	const last = tokens.at(-1);
	const mode = modes.find((option) => last === `--${option}`);
	if (mode) tokens.pop();
	const [command, ...rest] = tokens;
	if (["list", "ls", "status"].includes(command) && !mode && !rest.length) {
		const entries = await listWorktrees(run);
		ctx.ui.notify(command === "status" ? formatCurrentWorktreeStatus(entries) : formatWorktreeList(entries), "info");
		return;
	}
	if (command === "open" && !rest.length) {
		if (!ctx.hasUI) throw new Error("/pac-worktree open requires an interactive Pi session.");
		const entries = (await listWorktrees(run)).filter(({ path }) => path);
		if (!entries.length) { ctx.ui.notify("No Worktrunk worktrees with paths found.", "info"); return; }
		const labels = entries.map((entry) => [entry.branch ?? "(detached)", entry.path, formatRelation(entry), formatDirtyState(entry)].filter(Boolean).join(" · "));
		const selected = await ctx.ui.select("Open worktree", labels);
		if (!selected) return;
		const entry = entries[labels.indexOf(selected)];
		await openWorkspace(pi, ctx, { created: false, path: entry.path! }, entry.branch ?? "(detached)", mode);
		return;
	}
	if (command === "branch" && rest.length === 1 && !rest[0].startsWith("-")) {
		await openWorkspace(pi, ctx, await prepareWorkspace(run, rest[0]), rest[0], mode);
		return;
	}
	if (command === "scratch" && !mode && rest.length <= 1) {
		const name = rest[0] ?? randomUUID().slice(0, 12);
		if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new Error("Scratch names must be 1–40 lowercase letters, digits or hyphens, starting with a letter or digit.");
		const branch = `ladislas/feature/scratch-${name}`;
		const result = await prepareWorkspace(run, branch, { fresh: true, short: true, beforeSwitch: async () => {
			const remotes = (await run("git", ["remote"])).trim().split(/\s+/).filter(Boolean);
			const remote = preferredRemote(remotes);
			const refs = await run("git", ["ls-remote", "--symref", "--", remote, "HEAD", `refs/heads/${branch}`]);
			const base = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(refs)?.[1];
			if (!base) throw new Error(`Could not resolve the authoritative default branch on ${remote}.`);
			if (refs.split("\n").some((line) => line.endsWith(`\trefs/heads/${branch}`))) throw new Error(`Scratch branch ${branch} already exists on ${remote}.`);
			return { base: await fetchHead(run, remote, base) };
		} });
		await openWorkspace(pi, ctx, result, branch, "new");
		return;
	}
	const explicitPR = command === "pr";
	const target = parseGitHubTarget((explicitPR ? rest[0] : command) ?? "");
	const type = !explicitPR && rest[0] === "--type" && types.find((value) => value === rest[1]);
	if (!target || (!explicitPR && rest.length !== 0 && !(type && rest.length === 2)) || (explicitPR && rest.length !== 1)) throw new Error(usage);
	const resolved = await resolveTarget(run, target, explicitPR);
	if (type && resolved.value.__typename === "PullRequest") throw new Error("--type is only valid for issues.");
	const workspace = await prepareTarget(run, resolved, type || undefined);
	await openWorkspace(pi, ctx, workspace, workspace.branch, mode, {
		title: `#${resolved.value.number}: ${resolved.value.title}`,
		draft: resolved.value.url,
		submit: handoff?.prompt(resolved.value.url),
		status: workspace.status,
	});
}

async function prepareTarget(run: Run, { repo, value }: Awaited<ReturnType<typeof resolveTarget>>, type?: BranchType) {
	const pr = value.__typename === "PullRequest";
	if (pr && !sameRepo(value.headRepository, repo)) throw new Error("Fork PRs or PRs with a deleted head repository cannot be opened safely by this launcher.");
	const local = await localBranches(run);
	const remotes = await githubRemotes(run, repo);
	const remote = preferredRemote(remotes);
	const heads = await remoteHeads(run, remote, pr ? value.headRefName : undefined);
	const associated = pr ? undefined : issueAssociations(value, repo);
	const candidates = associated ? [...new Set([...local, ...heads.keys()])].filter((branch) => matchesIssueBranch(branch, value.number) || associated.branches.includes(branch)) : [];
	if (candidates.length > 1) throw new Error(`Multiple branches match issue #${value.number}: ${candidates.join(", ")}. Use /pac-worktree branch <name> or an explicit PR to choose.`);
	const branch = pr ? value.headRefName : candidates[0] ?? buildIssueBranch(value.number, type ?? (associated?.bug ? "bugfix" : "feature"));
	const published = heads.get(branch);
	if (pr && !published && !local.has(branch)) throw new Error(`Published PR head ${branch} is not available on ${remote}, and no local branch exists.`);
	if (pr || published) await verifyPushRemote(run, remote, repo);
	const workspace = await prepareWorkspace(run, branch, {
		short: !pr && !candidates.length,
		beforeSwitch: published ? async () => {
			const tracking = await fetchHead(run, remote, branch);
			await run("git", ["branch", "--track", "--", branch, tracking]);
			return { tracked: true };
		} : undefined,
	});
	const status = (pr || published) && local.has(branch) ? await remoteStatus(run, branch, published) : undefined;
	return { ...workspace, branch, status };
}

async function openWorkspace(pi: ExtensionAPI, ctx: ExtensionCommandContext, workspace: { path: string; created: boolean }, branch: string, explicit?: SessionMode, target?: { title: string; draft: string; submit?: string; status?: string }) {
	const mode = target?.submit || workspace.created ? "new" : await chooseSession(ctx, workspace.path, explicit);
	const summary = [`${workspace.created ? "Created worktree" : "Reusing existing worktree"} for ${target?.title ?? `branch: ${branch}`}`, `Branch: ${branch}`, `Path: ${workspace.path}`, target?.status].filter(Boolean).join("\n");
	if (!mode) { ctx.ui.notify(summary, "info"); return; }
	const launch: Launch = {
		mode,
		draft: workspace.created ? target?.draft : undefined,
		submit: target?.submit ? { prompt: target.submit, extension: fileURLToPath(import.meta.url) } : undefined,
	};
	const launched = await launchPi(pi, workspace.path, launch);
	ctx.ui.notify(`${summary}\n\n${launched.ok ? "Opened a new iTerm window for Pi. The original session is unchanged." : `Automatic launch failed: ${launched.error}\nWorktree retained; open Pi manually:\n${buildLaunchCommand(workspace.path, launch, true)}`}`, launched.ok ? "info" : "warning");
}
