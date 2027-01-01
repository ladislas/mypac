import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { stripVTControlCharacters } from "node:util";
import { analyzeLabels, buildApplyPlan, countPlannedChanges, hasCleanRequiredLabels } from "./drift.ts";
import { applyLabelPlan, fetchLabels, parseCommand, resolveRepo, type RunGh, setupError } from "./github.ts";
import { renderApplyPlan, renderApplyResults, renderCheckResult, renderHelp } from "./render.ts";
import type { LabelCheckResult } from "./types.ts";

type CheckContext = {
	repo: string;
	result: LabelCheckResult;
};

type Publish = (content: string, level?: "info" | "warning" | "error") => void;

function localReporter(ctx: ExtensionCommandContext): Publish {
	// Pi replaces consecutive TUI info notifications. Keep the details visible
	// when a plan, status line or recheck follows in the same command.
	let pending = "";
	return (content, level = "info") => {
		const text = stripVTControlCharacters(content);
		if (!ctx.hasUI) {
			process.stderr.write(`${text}\n`);
			return;
		}
		if (ctx.mode === "tui") {
			if (level === "info") {
				pending = pending ? `${pending}\n\n${text}` : text;
				ctx.ui.notify(pending, level);
				return;
			}
			pending = "";
		}
		ctx.ui.notify(text, level);
	};
}

function ghFor(pi: ExtensionAPI): RunGh {
	return async (args) => {
		const result = await pi.exec("gh", args, { timeout: 30_000 });
		if (result.code !== 0) {
			const output = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n");
			return { ok: false, error: output || `gh ${args.join(" ")} failed with exit code ${result.code}` };
		}
		return { ok: true, value: result.stdout };
	};
}

async function checkLabels(pi: ExtensionAPI, publish: Publish, repoArg?: string): Promise<CheckContext | undefined> {
	const resolved = await resolveRepo(ghFor(pi), repoArg);
	if (!resolved.ok) {
		publish(setupError(resolved.error), "error");
		return;
	}

	const labels = await fetchLabels(ghFor(pi), resolved.value);
	if (!labels.ok) {
		publish(setupError(labels.error), "error");
		return;
	}

	const result = analyzeLabels(labels.value);
	const clean = hasCleanRequiredLabels(result);
	const summary = clean ? "Pac workflow labels are up to date" : "Pac workflow label check found changes to review";
	publish(`${renderCheckResult(resolved.value, result)}\n\n${summary}`, clean ? "info" : "warning");
	return { repo: resolved.value, result };
}

async function applyLabels(pi: ExtensionAPI, ctx: ExtensionCommandContext, publish: Publish, repoArg?: string): Promise<void> {
	const check = await checkLabels(pi, publish, repoArg);
	if (!check) return;

	const plan = buildApplyPlan(check.result);
	const changeCount = countPlannedChanges(plan);
	publish(renderApplyPlan(check.repo, plan));

	if (changeCount === 0) {
		publish("No pac workflow label changes needed", "info");
		return;
	}

	if (!ctx.hasUI) {
		publish("Apply mode requires explicit interactive confirmation. Re-run this command in interactive/RPC mode.", "error");
		return;
	}

	const confirmed = await ctx.ui.confirm(
		"Apply pac workflow labels?",
		[
			`Repository: ${check.repo}`,
			`Renames: ${plan.renames.length}`,
			`Creates: ${plan.creates.length}`,
			`Metadata updates: ${plan.updates.length}`,
			`Conflicts skipped: ${plan.conflicts.length}`,
			"",
			"This will mutate GitHub labels. Continue?",
		].join("\n"),
	);

	if (!confirmed) {
		publish("Pac workflow label apply cancelled", "info");
		return;
	}

	const results = await applyLabelPlan(ghFor(pi), check.repo, plan);
	const success = results.every(result => result.success);
	const summary = success ? "Pac workflow label apply finished" : "Some label operations failed";
	publish(`${renderApplyResults(check.repo, results)}\n\n${summary}`, success ? "info" : "error");

	await checkLabels(pi, publish, check.repo);
}

async function showMenu(pi: ExtensionAPI, ctx: ExtensionCommandContext, publish: Publish, repo?: string): Promise<void> {
	if (!ctx.hasUI) {
		await checkLabels(pi, publish, repo);
		return;
	}

	const choice = await ctx.ui.select("Pac workflow setup", ["Labels: check (dry-run)", "Labels: apply changes", "Help"]);
	if (!choice) {
		publish("Pac workflow setup cancelled", "info");
		return;
	}
	if (choice.startsWith("Labels: check")) {
		await checkLabels(pi, publish, repo);
		return;
	}
	if (choice.startsWith("Labels: apply")) {
		await applyLabels(pi, ctx, publish, repo);
		return;
	}
	publish(renderHelp());
}

export default function pacSetupWorkflowsExtension(pi: ExtensionAPI): void {
	pi.registerCommand("pac-setup-workflows", {
		description: "Check or apply pac GitHub workflow labels",
		getArgumentCompletions: (prefix) => {
			const options = ["labels check", "labels apply", "labels check --repo ", "labels apply --repo ", "help"];
			const filtered = options.filter((option) => option.startsWith(prefix));
			return filtered.length > 0 ? filtered.map((option) => ({ value: option, label: option })) : null;
		},
		handler: async (args, ctx) => {
			const publish = localReporter(ctx);
			const parsed = parseCommand(args ?? "");
			if (parsed.action === "error") {
				publish(`${parsed.message}\n\n${renderHelp()}`, "error");
				return;
			}
			if (parsed.action === "help") {
				publish(renderHelp());
				return;
			}
			if (parsed.action === "check") {
				await checkLabels(pi, publish, parsed.repo);
				return;
			}
			if (parsed.action === "apply") {
				await applyLabels(pi, ctx, publish, parsed.repo);
				return;
			}
			await showMenu(pi, ctx, publish, parsed.repo);
		},
	});
}
