import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const sharedAppendSystemPath = path.join(packageRoot, "shared", "SHARED_APPEND_SYSTEM.md");

const PROJECT_CONTEXT_MARKER = "<project_context>";
const CURRENT_DATE_MARKER = "\nCurrent date:";
const CURRENT_WORKING_DIRECTORY_MARKER = "\nCurrent working directory:";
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
			const prompt = prompts.find((c) => `${c.name}.md` === file);
			if (!prompt) return;
			const template = await readFile(path.join(dir, file), "utf8");
			for (const [, name] of template.matchAll(/MYPAC_PACKAGE_ROOT\/skills\/([\w-]+)\/SKILL\.md/g)) {
				resources.add(prompt);
				const skill = commands.find((c) => c.source === "skill" && c.name === `skill:${name}`);
				if (skill) resources.add(skill);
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
	return `<shared_append_system_context>
Shared package append-system instructions and guidelines:

<shared_append_system_instructions path="${sharedAppendSystemPath}">
${sharedAppendSystemInstructions}
</shared_append_system_instructions>${guidance ? `\n\n${guidance}` : ""}
</shared_append_system_context>`;
}

export function insertSharedAppendSystemPrompt(
	systemPrompt: string,
	sharedAppendSystemPrompt: string,
	appendSystemPrompt?: string,
): string {
	if (!sharedAppendSystemPrompt) return systemPrompt;
	if (systemPrompt.includes(sharedAppendSystemPrompt)) return systemPrompt;

	const sharedBlock = `${sharedAppendSystemPrompt}\n\n`;
	if (appendSystemPrompt) {
		const appendIndex = systemPrompt.indexOf(appendSystemPrompt);
		if (appendIndex !== -1) {
			return `${systemPrompt.slice(0, appendIndex)}${sharedBlock}${systemPrompt.slice(appendIndex)}`;
		}
	}

	const projectContextIndex = systemPrompt.indexOf(PROJECT_CONTEXT_MARKER);
	if (projectContextIndex !== -1) {
		return `${systemPrompt.slice(0, projectContextIndex)}${sharedBlock}${systemPrompt.slice(projectContextIndex)}`;
	}

	const currentDateIndex = systemPrompt.indexOf(CURRENT_DATE_MARKER);
	if (currentDateIndex !== -1) {
		return `${systemPrompt.slice(0, currentDateIndex)}\n\n${sharedBlock}${systemPrompt.slice(currentDateIndex + 1)}`;
	}

	return `${systemPrompt}\n\n${sharedAppendSystemPrompt}`;
}

export function appendVerbositySteeringPrompt(systemPrompt: string): string {
	if (systemPrompt.includes(VERBOSITY_STEERING_PROMPT)) return systemPrompt;

	const currentDateIndex = systemPrompt.indexOf(CURRENT_DATE_MARKER);
	if (currentDateIndex !== -1) {
		return `${systemPrompt.slice(0, currentDateIndex)}\n\n${VERBOSITY_STEERING_PROMPT}${systemPrompt.slice(currentDateIndex)}`;
	}

	const currentWorkingDirectoryIndex = systemPrompt.indexOf(CURRENT_WORKING_DIRECTORY_MARKER);
	if (currentWorkingDirectoryIndex !== -1) {
		return `${systemPrompt.slice(0, currentWorkingDirectoryIndex)}\n\n${VERBOSITY_STEERING_PROMPT}${systemPrompt.slice(currentWorkingDirectoryIndex)}`;
	}

	return `${systemPrompt}\n\n${VERBOSITY_STEERING_PROMPT}`;
}
