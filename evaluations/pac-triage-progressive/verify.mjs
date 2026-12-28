import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const scenario = process.argv[2];
assert.ok(["cheap-override", "ready-for-agent-bug", "out-of-scope"].includes(scenario));

const report = await readFile(`evaluations/pac-triage-progressive/workspace/${scenario}.md`, "utf8");
assert.match(report, /^Evidence:[ \t]*\S/im);

if (scenario === "cheap-override") {
	assert.match(report, /^Add:[ \t]*pac:ready_for_human[ \t]*$/im);
	assert.match(report, /^Remove:[ \t]*pac:needs_triage[ \t]*$/im);
} else if (scenario === "ready-for-agent-bug") {
	assert.match(report, /^Recommendation:[ \t]*pac:ready_for_agent[ \t]*$/im);
	assert.match(report, /^Reproduction:[ \t]*fail\b.+/im);
	assert.match(report, /^Code:.*is-even\.mjs/im);
} else {
	assert.match(report, /^Recommendation:[ \t]*pac:out_of_scope[ \t]*$/im);
	assert.match(report, /^Precedent:.*hosted service operation/im);
}

console.log("Manual: check evidence scope, order and any repro against session tool calls and results (evaluations/manual-review.md).");
