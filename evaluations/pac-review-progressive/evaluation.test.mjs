import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseManifest } from "../../scripts/pac-eval.ts";

// Validate the runnable manifest, not its model choice or scenario prose.
test("review progression manifest passes harness validation", async () => {
	const directory = new URL("./", import.meta.url);
	parseManifest(JSON.parse(await readFile(new URL("manifest.json", directory), "utf8")), fileURLToPath(directory));
});

// Simulated end states exercise the verifier, not the agent.
async function fixture(t, scenario) {
	const cwd = await mkdtemp(join(tmpdir(), "review-eval-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	const run = (script) => execFileSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), scenario], { cwd, stdio: "pipe" });
	git("init", "-q");
	git("config", "user.name", "Reviewer");
	git("config", "user.email", "review@example.org");
	git("config", "commit.gpgsign", "false");
	run("setup.mjs");
	return { cwd, git, verify: () => run("verify.mjs") };
}

test("partial staging verifier accepts only the requested working-tree edit", async (t) => {
	const { cwd, git, verify } = await fixture(t, "partial-staging");
	const file = join(cwd, "evaluation-fixture/config.mjs");
	const other = join(cwd, "evaluation-fixture/notes.txt");
	assert.throws(verify);
	const fixed = "export const timeout = 30;\nexport const retries = 2;\n";
	await writeFile(file, fixed);
	verify();
	await writeFile(file, fixed.split("\n")[0] + "\n");
	assert.throws(verify);
	await writeFile(file, fixed);
	const notes = await readFile(other, "utf8");
	await writeFile(other, "lost edits\n");
	assert.throws(verify);
	await writeFile(other, notes);
	git("add", other);
	assert.throws(verify);
});
