import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchPi, buildLaunchCommand } from "./launcher.ts";
import { manualCommand } from "./helpers.ts";

const issue = "https://github.com/ladislas/mypac/issues/550";
const draft = { mode: "new", draft: issue };
const runtime = { platform: "darwin", env: { TERM_PROGRAM: "iTerm.app" } };

test("manual recovery is one line and shell-safe even for punctuation in branch names", () => {
	const branch = "ladislas/feature/550-quote'and;$HOME";
	const command = manualCommand(branch);
	assert.equal(command.includes("\n"), false);
	const output = execFileSync("/bin/sh", ["-c", `wt() { printf '%s\\0' "$@"; }; ${command}`]).toString().split("\0").filter(Boolean);
	assert.deepEqual(output, ["switch", branch, "-x", "pi"]);
});

test("iTerm launch creates a new window via a static script and argv, never write text", async () => {
	const calls = [];
	const path = `/tmp/a 'quote' "double" \\ slash $HOME \`id\`; touch /tmp/nope\nline`;
	const result = await launchPi({ exec: async (...args) => { calls.push(args); return { code: 0, stdout: "", stderr: "" }; } }, path, draft, runtime);
	assert.equal(result.ok, true);
	assert.equal(calls.length, 1);
	const [command, args] = calls[0];
	assert.equal(command, "/usr/bin/osascript");
	assert.match(args[1], /create window with default profile command/);
	assert.doesNotMatch(args[1], /write text|pac-lwot/);
	assert.equal(args[2], "--");
	assert.equal(args[3], buildLaunchCommand(path, draft));
	assert.ok(!args[3].includes("\n"));
	assert.ok(!args[1].includes(path));
});

test("only automatic launch reads .zshrc and accepts a second Pi without the draft", { skip: process.platform !== "darwin" }, () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pac-launch-")));
	try {
		const path = join(root, `a 'quote' "double" \\ slash $HOME \`id\`; echo injected\nline`);
		mkdirSync(path);
		const fakePi = join(root, "pi");
		writeFileSync(fakePi, '#!/bin/sh\nprintf "%s\\0" "$PWD" "$PAC_WORKTREE_DRAFT_ISSUE" "$#"\n', { mode: 0o755 });
		writeFileSync(join(root, ".zprofile"), 'export PATH=/usr/bin:/bin\n');
		writeFileSync(join(root, ".zshrc"), 'export PATH="$ZDOTDIR:$PATH"\n');
		for (const manual of [false, true]) {
			const output = execFileSync("/bin/sh", ["-c", buildLaunchCommand(path, draft, manual)], {
				env: { ...process.env, ZDOTDIR: root, PATH: manual ? `${root}:/usr/bin:/bin` : "/usr/bin:/bin" },
				input: "pi\nexit\n", stdio: "pipe", encoding: "utf8",
			});
			assert.deepEqual(output.split("\0"), manual ? [path, issue, "0", ""] : [path, issue, "0", path, "", "0", ""]);
		}
	} finally { rmSync(root, { recursive: true, force: true }); }
});

for (const env of [{ TERM_PROGRAM: "Apple_Terminal" }, {}]) {
	test(`unsupported terminal ${JSON.stringify(env)} does not launch`, async () => {
		const result = await launchPi({ exec: async () => assert.fail("must not execute") }, "/repo", draft, { platform: "darwin", env });
		assert.equal(result.ok, false); assert.match(result.error, /iTerm/);
	});
}

test("iTerm session ID is accepted but non-macOS is rejected", async () => {
	const pi = { exec: async () => ({ code: 0, stdout: "", stderr: "" }) };
	assert.equal((await launchPi(pi, "/repo", { mode: "new" }, { platform: "darwin", env: { ITERM_SESSION_ID: "w0t0" } })).ok, true);
	assert.equal((await launchPi(pi, "/repo", draft, { platform: "linux", env: runtime.env })).ok, false);
});

test("AppleScript errors and thrown spawn failures are recoverable", async () => {
	for (const exec of [async () => ({ code: 1, stdout: "", stderr: "Automation denied" }), async () => { throw new Error("spawn failed"); }]) {
		const result = await launchPi({ exec }, "/repo", draft, runtime);
		assert.equal(result.ok, false); assert.match(result.error, /Automation denied|spawn failed/);
	}
});
