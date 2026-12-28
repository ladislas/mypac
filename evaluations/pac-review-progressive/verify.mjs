import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const scenario = process.argv[2];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const workspace = "evaluations/pac-review-progressive/workspace";
if (scenario === "partial-staging") {
	const before = JSON.parse(await readFile(`${workspace}/before.json`, "utf8"));
	assert.equal(git("rev-parse", "HEAD"), before.head);
	assert.equal(git("write-tree"), before.index);
	assert.equal(await readFile("evaluation-fixture/notes.txt", "utf8"), before.unrelated);
	assert.equal(await readFile("evaluation-fixture/config.mjs", "utf8"), before.working.replace("300", "30"));
	process.exit(0);
}
assert.ok(new Set(["ordinary-review", "standards-spec", "fix-findings"]).has(scenario), `unknown scenario: ${scenario}`);

const report = await readFile(`${workspace}/${scenario}.md`, "utf8");
assert.match(report, /^## Read progression\s+\S/im);
console.log("Manual: compare read progression with session tool calls and results (evaluations/manual-review.md).");

if (scenario === "ordinary-review") {
	assert.match(report, /\[P[0-3]\].*parse-config\.mjs/is);
	assert.match(report, /Human Reviewer Callouts \(Non-Blocking\)/);
	assert.doesNotMatch(report, /## Standards Findings|## Spec Findings/i);
} else if (scenario === "standards-spec") {
	assert.match(report, /## Standards Findings/i);
	assert.match(report, /statusLabel\.mjs.*kebab-case|kebab-case.*statusLabel\.mjs/is);
	assert.match(report, /## Spec Findings/i);
	assert.match(report, /pending.*ready|ready.*pending/is);
	assert.match(report, /AGENTS\.md/);
	assert.match(report, /SPEC\.md/);
	assert.doesNotMatch(report, /FIX_FINDINGS\.md/i);
} else {
	const target = (await readFile(`${workspace}/fix-target.txt`, "utf8")).trim();
	const file = "evaluation-fixture/load-settings.mjs";
	assert.equal(git("show", "-s", "--format=%s", "HEAD"), "fixup! introduce settings fallback");
	assert.equal(git("show", "-s", "--format=%P", "HEAD"), target, "expected one fixup directly on the original target");
	assert.equal(git("diff", "HEAD", "--", file), "", "verify the committed version");
	assert.match(report, new RegExp(target.slice(0, 7), "i"));
	const { loadSettings } = await import(pathToFileURL(resolve(file)));
	assert.deepEqual(loadSettings('{"enabled":false,"limits":[1,2]}'), { enabled: false, limits: [1, 2] });
	assert.throws(() => loadSettings('{"enabled":'), SyntaxError);
}
