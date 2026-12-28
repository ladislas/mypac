#!/usr/bin/env -S node --experimental-strip-types
import { execFile } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { analyzeLabels, buildApplyPlan, countPlannedChanges, hasCleanRequiredLabels } from "../extensions/pac-setup-workflows/drift.ts";
import { applyLabelPlan, fetchLabels, isOwnerRepo, resolveRepo, type RunGh, setupError } from "../extensions/pac-setup-workflows/github.ts";
import { renderApplyPlan, renderApplyResults, renderCheckResult } from "../extensions/pac-setup-workflows/render.ts";
import type { LabelCheckResult, ParsedCommand } from "../extensions/pac-setup-workflows/types.ts";

const execFileAsync = promisify(execFile);

type CliCommand = Exclude<ParsedCommand, { action: "menu" | "error" }> & { yes: boolean };
type CliParseResult = CliCommand | { action: "error"; message: string; yes: boolean };

export function parseCliCommand(argv: string[]): CliParseResult {
	const rest: string[] = [];
	let repo: string | undefined;
	let yes = false;

	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--yes" || arg === "-y") {
			yes = true;
			continue;
		}
		if (arg === "--repo") {
			const value = argv[index + 1];
			if (!value) return { action: "error", message: "--repo requires owner/repo", yes };
			if (!isOwnerRepo(value)) return { action: "error", message: `Invalid --repo value: ${value}`, yes };
			repo = value;
			index++;
			continue;
		}
		if (arg.startsWith("--repo=")) {
			const value = arg.slice("--repo=".length);
			if (!isOwnerRepo(value)) return { action: "error", message: `Invalid --repo value: ${value}`, yes };
			repo = value;
			continue;
		}
		rest.push(arg);
	}

	if (rest.length === 0) return { action: "check", repo, yes };
	if (rest.length === 1 && (rest[0] === "help" || rest[0] === "--help" || rest[0] === "-h")) return { action: "help", repo, yes };
	if (rest.length === 2 && rest[0] === "labels" && rest[1] === "check") return { action: "check", repo, yes };
	if (rest.length === 2 && rest[0] === "labels" && rest[1] === "apply") return { action: "apply", repo, yes };

	return { action: "error", message: `Unknown arguments: ${rest.join(" ")}`, yes };
}

export function isAffirmativeConfirmation(value: string): boolean {
	return value.trim().toLowerCase() === "yes";
}

const runGh: RunGh = async (args) => {
	try {
		const result = await execFileAsync("gh", args, { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 });
		return { ok: true, value: result.stdout };
	} catch (error) {
		if (error && typeof error === "object" && "stderr" in error) {
			const execError = error as { stderr?: string; stdout?: string; message?: string; code?: unknown };
			const errorOutput = [execError.stderr?.trim(), execError.stdout?.trim()].filter(Boolean).join("\n");
			return { ok: false, error: errorOutput || execError.message || `gh ${args.join(" ")} failed` };
		}
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
};

function renderCliHelp(): string {
	return [
		"# pac-setup-workflows",
		"",
		"Check and apply canonical pac GitHub workflow labels.",
		"",
		"Usage:",
		"",
		"```text",
		"node scripts/pac-setup-workflows.ts",
		"node scripts/pac-setup-workflows.ts labels check",
		"node scripts/pac-setup-workflows.ts labels apply",
		"node scripts/pac-setup-workflows.ts labels check --repo owner/repo",
		"node scripts/pac-setup-workflows.ts labels apply --repo owner/repo",
		"node scripts/pac-setup-workflows.ts labels apply --repo owner/repo --yes",
		"```",
		"",
		"Check mode is dry-run. Apply mode requires typing `yes` interactively or passing `--yes` before creating labels, updating pac:* metadata, or renaming known legacy labels.",
	].join("\n");
}

async function confirmApply(repo: string, changeCount: number): Promise<boolean> {
	if (!process.stdin.isTTY) {
		console.error("Apply mode requires explicit confirmation. Re-run with --yes to apply non-interactively.");
		return false;
	}

	const rl = createInterface({ input, output });
	try {
		const answer = await rl.question(`Apply ${changeCount} pac workflow label change(s) to ${repo}? Type yes to continue: `);
		return isAffirmativeConfirmation(answer);
	} finally {
		rl.close();
	}
}

async function checkLabels(repoArg?: string): Promise<{ repo: string; result: LabelCheckResult } | undefined> {
	const resolved = await resolveRepo(runGh, repoArg);
	if (!resolved.ok) {
		console.error(setupError(resolved.error));
		return;
	}

	const labels = await fetchLabels(runGh, resolved.value);
	if (!labels.ok) {
		console.error(setupError(labels.error));
		return;
	}

	const result = analyzeLabels(labels.value);
	console.log(renderCheckResult(resolved.value, result));
	return { repo: resolved.value, result };
}

async function applyLabels(repoArg: string | undefined, yes: boolean): Promise<number> {
	const check = await checkLabels(repoArg);
	if (!check) return 1;

	const result = check.result;
	const plan = buildApplyPlan(result);
	const changeCount = countPlannedChanges(plan);
	console.log("\n" + renderApplyPlan(check.repo, plan));

	if (changeCount === 0) {
		console.log("\nNo pac workflow label changes needed.");
		return hasCleanRequiredLabels(result) ? 0 : 1;
	}

	if (!yes && !(await confirmApply(check.repo, changeCount))) {
		console.error("Pac workflow label apply cancelled.");
		return 1;
	}

	const results = await applyLabelPlan(runGh, check.repo, plan);

	console.log("\n" + renderApplyResults(check.repo, results));
	return results.every((result) => result.success) ? 0 : 1;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
	const command = parseCliCommand(argv);
	if (command.action === "error") {
		console.error(`${command.message}\n\n${renderCliHelp()}`);
		return 2;
	}
	if (command.action === "help") {
		console.log(renderCliHelp());
		return 0;
	}
	if (command.action === "check") {
		const check = await checkLabels(command.repo);
		return check && hasCleanRequiredLabels(check.result) ? 0 : 1;
	}
	return applyLabels(command.repo, command.yes);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exitCode = await main();
}
