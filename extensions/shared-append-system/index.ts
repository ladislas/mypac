import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	appendVerbositySteeringPrompt,
	formatSharedAppendSystemPrompt,
	insertSharedAppendSystemPrompt,
	loadSharedAppendSystemInstructions,
	workflowRootGuidance,
} from "./prompt.ts";

export default function sharedAppendSystemExtension(pi: ExtensionAPI) {
	let sharedAppendSystemPrompt = "";

	pi.on("session_start", async () => {
		const instructions = await loadSharedAppendSystemInstructions();
		const guidance = await workflowRootGuidance(pi.getCommands());
		sharedAppendSystemPrompt = formatSharedAppendSystemPrompt(instructions, guidance);
	});

	pi.on("before_agent_start", async (event) => {
		const systemPrompt = insertSharedAppendSystemPrompt(
			event.systemPrompt,
			sharedAppendSystemPrompt,
			event.systemPromptOptions?.appendSystemPrompt,
		);

		return {
			systemPrompt: appendVerbositySteeringPrompt(systemPrompt),
		};
	});
}
