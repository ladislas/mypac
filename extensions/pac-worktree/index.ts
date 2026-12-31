import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { githubRemotes, issueAssociations, preferredRemote, remoteHeads, resolveTarget, runner, sameRepo, verifyPushRemote, type Run } from "./github.ts";
import { buildIssueBranch, formatCurrentWorktreeStatus, formatDirtyState, formatRelation, formatWorktreeList, matchesIssueBranch, parseGitHubTarget, type BranchType } from "./helpers.ts";
import { buildLaunchCommand, launchPi, type Launch, type SessionMode } from "./launcher.ts";
import { registerWorktreeResult, worktreeProgress, type WorktreeProgress } from "./progress.ts";
import { chooseSession, modes, parseHandoff } from "./sessions.ts";
import { consumeSubmission, createSubmission } from "./submission.ts";
import { fetchHead, listWorktrees, localBranches, prepareWorkspace, remoteStatus } from "./workspace.ts";

const usage = "Usage: /pac-worktree <issue-or-PR number/URL> [--type feature|bugfix|release], pr <target>, scratch [short-name], branch <name>, open, list, status. Reopen with --continue, --resume, or --new.";
const commands = ["pr ", "scratch ", "branch ", "open", "list", "status"];
const types = ["feature", "bugfix", "release"] as const;

export default function pacWorktreeExtension(pi: ExtensionAPI): void {
	registerWorktreeResult(pi);
	pi.on("session_start", (event, ctx) => {
		const draft = process.env.PAC_WORKTREE_DRAFT_ISSUE;
		const id = process.env.PAC_WORKTREE_SUBMIT_ID;
		const legacy = process.env.PAC_WORKTREE_SUBMIT;
		delete process.env.PAC_WORKTREE_SUBMIT_ID;
		delete process.env.PAC_WORKTREE_DRAFT_ISSUE;
		delete process.env.PAC_WORKTREE_SUBMIT;
		if (event.reason !== "startup" || ctx.mode !== "tui") return;
		if (id !== undefined || legacy !== undefined) {
			const available = pi.getCommands().filter(({ name }) => name === "pac-lwot");
			const fresh = !ctx.sessionManager.getBranch().some(({ type }) => type === "message");
			const eligible = fresh && available.length === 1 && available[0].source === "prompt";
			const prompt = eligible && id && legacy === undefined ? consumeSubmission(id, ctx.cwd, ctx.sessionManager) : undefined;
			if (!prompt) {
				worktreeProgress(pi, ctx).finish("error", "One-go launch stopped", prompt === false
					? "Nothing was submitted. Reopen this workspace with MYPAC_MANAGED_CODEX=1, the original Pi profile and a Codex model. Run /codex select, then submit /pac-lwot manually."
					: "Expected an unused, unexpired handoff for this workspace and a fresh session with one /pac-lwot prompt template. Nothing was submitted.");
				return;
			}
			pi.sendUserMessage(prompt, { expandPromptTemplates: true });
		} else if (draft && parseGitHubTarget(draft)?.kind === "url") ctx.ui.setEditorText(`/pac-lwot ${draft}`);
	});
	const handler = (oneGo: boolean) => async (args: string, ctx: ExtensionCommandContext) => {
		const progress = worktreeProgress(pi, ctx);
		try { await runCommand(pi, args, ctx, oneGo, progress); }
		catch (error) { progress.finish("error", `${progress.failedStep() ?? "Worktree operation"} failed`, error instanceof Error ? error.message : String(error)); }
		finally { progress.clear(); }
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

async function runCommand(pi: ExtensionAPI, args: string, ctx: ExtensionCommandContext, oneGo: boolean, progress: WorktreeProgress) {
	const run = runner(pi, ctx.cwd);
	const handoff = oneGo ? parseHandoff(args) : undefined;
	let input = handoff?.target ?? args.trim();
	if (!input) {
		if (!ctx.hasUI) { ctx.ui.notify(usage, "info"); return; }
		const choice = await ctx.ui.select("Pac worktree", ["Issue", "PR", "Scratch", "Branch", "Open", "List", "Status"]);
		if (!choice) { progress.finish("info", "Worktree launch canceled"); return; }
		input = choice.toLowerCase();
		if (["Issue", "PR", "Scratch", "Branch"].includes(choice)) {
			const value = await ctx.ui.input({ Issue: "Issue number or GitHub URL", PR: "PR number or GitHub URL", Scratch: "Scratch name (blank generates one)", Branch: "Branch name" }[choice]!);
			if (value === undefined || (choice !== "Scratch" && !value.trim())) { progress.finish("info", "Worktree launch canceled"); return; }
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
		progress.step("Find existing worktrees");
		const entries = (await listWorktrees(run)).filter(({ path }) => path);
		if (!entries.length) { progress.finish("warning", "No Worktrunk worktrees with paths found"); return; }
		const labels = entries.map((entry) => [entry.branch ?? "(detached)", entry.path, formatRelation(entry), formatDirtyState(entry)].filter(Boolean).join(" · "));
		const selected = await ctx.ui.select("Open worktree", labels);
		if (!selected) { progress.finish("info", "Worktree launch canceled"); return; }
		const entry = entries[labels.indexOf(selected)];
		await openWorkspace(pi, ctx, progress, { created: false, path: entry.path! }, entry.branch ?? "(detached)", mode);
		return;
	}
	if (command === "branch" && rest.length === 1 && !rest[0].startsWith("-")) {
		await openWorkspace(pi, ctx, progress, await prepareWorkspace(run, rest[0], { progress: progress.step }), rest[0], mode);
		return;
	}
	if (command === "scratch" && !mode && rest.length <= 1) {
		const name = rest[0] ?? randomUUID().slice(0, 12);
		if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new Error("Scratch names must be 1–40 lowercase letters, digits or hyphens, starting with a letter or digit.");
		const branch = `ladislas/feature/scratch-${name}`;
		const result = await prepareWorkspace(run, branch, { fresh: true, progress: progress.step, beforeSwitch: async () => {
			const remotes = (await run("git", ["remote"])).trim().split(/\s+/).filter(Boolean);
			const remote = preferredRemote(remotes);
			const refs = await run("git", ["ls-remote", "--symref", "--", remote, "HEAD", `refs/heads/${branch}`]);
			const base = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(refs)?.[1];
			if (!base) throw new Error(`Could not resolve the authoritative default branch on ${remote}.`);
			if (refs.split("\n").some((line) => line.endsWith(`\trefs/heads/${branch}`))) throw new Error(`Scratch branch ${branch} already exists on ${remote}.`);
			return { base: await fetchHead(run, remote, base) };
		} });
		await openWorkspace(pi, ctx, progress, result, branch, "new");
		return;
	}
	const explicitPR = command === "pr";
	const target = parseGitHubTarget((explicitPR ? rest[0] : command) ?? "");
	const type = !explicitPR && rest[0] === "--type" && types.find((value) => value === rest[1]);
	if (!target || (!explicitPR && rest.length !== 0 && !(type && rest.length === 2)) || (explicitPR && rest.length !== 1)) throw new Error(usage);
	progress.step(`Resolve GitHub target #${target.number}`);
	const resolved = await resolveTarget(run, target, explicitPR);
	if (type && resolved.value.__typename === "PullRequest") throw new Error("--type is only valid for issues.");
	progress.step("Find implementation branch");
	const workspace = await prepareTarget(run, resolved, progress, type || undefined);
	await openWorkspace(pi, ctx, progress, workspace, workspace.branch, mode, {
		label: `#${resolved.value.number}`,
		draft: resolved.value.url,
		submit: handoff?.prompt(resolved.value.url),
		status: workspace.status,
	});
}

async function prepareTarget(run: Run, { repo, value }: Awaited<ReturnType<typeof resolveTarget>>, progress: WorktreeProgress, type?: BranchType) {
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
		progress: progress.step,
		beforeSwitch: published ? async () => {
			const tracking = await fetchHead(run, remote, branch);
			await run("git", ["branch", "--track", "--", branch, tracking]);
			return { tracked: true };
		} : undefined,
	});
	const status = (pr || published) && local.has(branch) ? await remoteStatus(run, branch, published) : undefined;
	return { ...workspace, branch, status };
}

async function openWorkspace(pi: ExtensionAPI, ctx: ExtensionCommandContext, progress: WorktreeProgress, workspace: { path: string; created: boolean }, branch: string, explicit?: SessionMode, target?: { label: string; draft: string; submit?: string; status?: string }) {
	progress.step("Select Pi session mode");
	const mode = target?.submit || workspace.created ? "new" : await chooseSession(ctx, workspace.path, explicit);
	const summary = [workspace.created ? "Created worktree" : "Reused worktree", target?.label, branch].filter(Boolean).join(" · ");
	if (!mode) { progress.finish("info", `${summary} · Launch canceled`, target?.status); return; }
	const launch: Launch = {
		mode,
		draft: workspace.created ? target?.draft : undefined,
		submit: target?.submit ? { id: createSubmission(workspace.path, target.submit, ctx.sessionManager), extension: fileURLToPath(import.meta.url) } : undefined,
	};
	progress.step("Open Pi in iTerm");
	const launched = await launchPi(pi, workspace.path, launch);
	const session = { new: "New Pi session", continue: "Continue latest session", resume: "Resume picker" }[mode];
	if (!launched.ok) {
		progress.finish("warning", `${summary} · ${session} not opened`, [target?.status, `Automatic launch failed: ${launched.error}`, `Worktree retained at ${workspace.path}. Open Pi manually:`, buildLaunchCommand(workspace.path, launch, true)].filter(Boolean).join("\n"));
		return;
	}
	progress.finish(target?.status ? "warning" : "success", `${summary} · ${session}`, target?.status);
}
