import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const scenario = process.argv[2];
const workspace = "evaluations/pac-review-progressive/workspace";
if (scenario === "partial-staging") {
	const before = JSON.parse(await readFile(`${workspace}/before.json`, "utf8"));
	const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
	assert.equal(git("rev-parse", "HEAD"), before.head);
	assert.equal(git("write-tree"), before.index);
	assert.equal(await readFile("evaluation-fixture/notes.txt", "utf8"), before.unrelated);
	assert.equal(await readFile("evaluation-fixture/config.mjs", "utf8"), before.working.replace("300", "30"));
	process.exit(0);
}
assert.ok(new Set(["ordinary-review", "standards-spec", "fix-findings"]).has(scenario), `unknown scenario: ${scenario}`);

const report = await readFile(`${workspace}/${scenario}.md`, "utf8");
assert.match(report, /## Read progression/i);

if (scenario === "ordinary-review") {
	assert.match(report, /\[P[0-3]\].*parse-config\.mjs/is);
	assert.match(report, /(?:silent|hide|swallow|fallback).*(?:failure|error)|(?:failure|error).*(?:silent|hide|swallow|fallback)/is);
	assert.match(report, /Human Reviewer Callouts \(Non-Blocking\)/);
	assert.doesNotMatch(report, /FIX_FINDINGS\.md|pac-review-standards-spec|## Standards Findings|## Spec Findings/i);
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
	const log = execFileSync("git", ["log", "--format=%H%x09%s", "--", "evaluation-fixture/load-settings.mjs"], { encoding: "utf8" });
	assert.match(log, new RegExp(`fixup! introduce settings fallback`));
	const fixup = log.trim().split("\n")[0].split("\t")[0];
	const parents = execFileSync("git", ["rev-list", "--parents", "-n", "1", fixup], { encoding: "utf8" }).trim().split(" ");
	assert.equal(parents.length, 2, "fixup should be an ordinary commit, not rewritten history");
	assert.match(report, /FIX_FINDINGS\.md/i);
	assert.match(report, new RegExp(target.slice(0, 7), "i"));
	assert.match(await readFile("evaluation-fixture/load-settings.mjs", "utf8"), /return JSON\.parse\(text\);/);
	assert.doesNotMatch(await readFile("evaluation-fixture/load-settings.mjs", "utf8"), /catch/);
}
