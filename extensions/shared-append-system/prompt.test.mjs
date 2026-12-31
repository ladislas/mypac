import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { workflowRootGuidance } from "./prompt.ts";

const baseDir = fileURLToPath(new URL("../../", import.meta.url));
const sourceInfo = { origin: "package", baseDir };
const prompt = { source: "prompt", name: "pac-explore", sourceInfo };
const skill = { source: "skill", name: "skill:pac-explore", sourceInfo };

test("unresolved or conflicting command ownership never authorizes a workflow root", async () => {
	assert.match(await workflowRootGuidance([prompt, skill]), /^MYPAC_PACKAGE_ROOT: /);
	const missing = { ...sourceInfo, baseDir: `${baseDir}nonexistent-package` };
	for (const commands of [
		[prompt],
		[prompt, { ...skill, sourceInfo: missing }],
		[prompt, { ...skill, sourceInfo: { ...sourceInfo, origin: "top-level" } }],
		[prompt, skill, { ...prompt, sourceInfo: missing }],
		[prompt, skill, { ...skill, sourceInfo: missing }],
	]) {
		assert.equal(await workflowRootGuidance(commands), "");
	}
});
