import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	VERBOSITY_STEERING_PROMPT,
	formatSharedAppendSystemPrompt,
	loadSharedAppendSystemInstructions,
	workflowRootGuidance,
} from "./prompt.ts";

export default function sharedAppendSystemExtension(pi: ExtensionAPI) {
	let sharedAppendSystemPrompt = "";
	let validatedOwner = false;

	pi.on("session_start", async () => {
		const instructions = await loadSharedAppendSystemInstructions();
		const guidance = await workflowRootGuidance(pi.getCommands());
		validatedOwner = Boolean(guidance);
		sharedAppendSystemPrompt = formatSharedAppendSystemPrompt(instructions, guidance);
	});

	pi.on("before_agent_start", ({ systemPromptOptions: { sections } }) => {
		// A second package copy without a validated root may only fill an empty slot.
		if (sharedAppendSystemPrompt && (validatedOwner || !sections.shared_append_system_context)) {
			sections.shared_append_system_context = sharedAppendSystemPrompt;
		}
		sections.mypac_verbosity = VERBOSITY_STEERING_PROMPT;
	});
}
