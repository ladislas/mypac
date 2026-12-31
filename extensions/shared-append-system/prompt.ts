import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const sharedAppendSystemPath = path.join(packageRoot, "shared", "SHARED_APPEND_SYSTEM.md");

export const VERBOSITY_STEERING_PROMPT = "Be terse; avoid restating existing context unless it is necessary.";

export async function loadSharedAppendSystemInstructions(): Promise<string> {
	try {
		return (await readFile(sharedAppendSystemPath, "utf8")).trim();
	} catch {
		return "";
	}
}

export async function workflowRootGuidance(commands: SlashCommandInfo[]): Promise<string> {
	try {
		// Pi selects prompts and skills independently. Derive their links from our own
		// shipped templates once per load, never from user input or conversation history.
		const dir = path.join(packageRoot, "prompts");
		const prompts = commands.filter((c) => c.source === "prompt");
		const resources = new Set<SlashCommandInfo>();
		await Promise.all((await readdir(dir)).map(async (file) => {
			const matches = prompts.filter((c) => `${c.name}.md` === file);
			if (!matches.length) return;
			const template = await readFile(path.join(dir, file), "utf8");
			for (const [, name] of template.matchAll(/MYPAC_PACKAGE_ROOT\/skills\/([\w-]+)\/SKILL\.md/g)) {
				for (const prompt of matches) resources.add(prompt);
				for (const command of commands) {
					if (command.source === "skill" && command.name === `skill:${name}`) resources.add(command);
				}
			}
		}));
		if (![...resources].some((c) => c.source === "skill")) return "";
		const root = await realpath(packageRoot);
		const owners = new Set<string>();
		for (const { sourceInfo } of resources) {
			if (sourceInfo.origin !== "package" || !sourceInfo.baseDir) return "";
			owners.add(sourceInfo.baseDir);
		}
		for (const owner of owners) {
			if (await realpath(owner) !== root) return "";
		}
		return `MYPAC_PACKAGE_ROOT: ${root}

Replace the MYPAC_PACKAGE_ROOT prefix in mypac resource paths with the absolute path above. Never resolve these paths against the working directory.`;
	} catch {
		return "";
	}
}

export function formatSharedAppendSystemPrompt(sharedAppendSystemInstructions: string, guidance = ""): string {
	if (!sharedAppendSystemInstructions) return "";
	return `Shared package append-system instructions and guidelines:

<shared_append_system_instructions path="${sharedAppendSystemPath}">
${sharedAppendSystemInstructions}
</shared_append_system_instructions>${guidance ? `\n\n${guidance}` : ""}`;
}
