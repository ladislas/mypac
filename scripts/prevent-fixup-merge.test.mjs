import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const testDir = dirname(fileURLToPath(import.meta.url));
const scriptSource = join(testDir, "prevent-fixup-merge.sh");

function run(command, args, options = {}) {
	const { allowFailure, env, ...spawnOptions } = options;
	const result = spawnSync(command, args, {
		encoding: "utf8",
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			MISE_AUTO_INSTALL: "false",
			MISE_TRUSTED_CONFIG_PATHS: options.cwd,
			PROBE: join(options.cwd, ".git"),
			...env,
		},
		...spawnOptions,
	});

	if (allowFailure !== true && result.status !== 0) {
		throw new Error([
			`Command failed: ${command} ${args.join(" ")}`,
			`status: ${result.status}`,
			`stdout: ${result.stdout}`,
			`stderr: ${result.stderr}`,
		].join("\n"));
	}

	return result;
}

function createRepo(t) {
	const dir = mkdtempSync(join(tmpdir(), "prevent-fixup-merge-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	run("git", ["init", "--initial-branch=main"], { cwd: dir });
	run("git", ["config", "user.name", "Test User"], { cwd: dir });
	run("git", ["config", "user.email", "test@example.com"], { cwd: dir });
	writeFileSync(join(dir, "file.txt"), "base\n");
	run("git", ["add", "file.txt"], { cwd: dir });
	run("git", ["commit", "-m", "base"], { cwd: dir });
	return dir;
}

function commitOnBranch(repo, branch, subject) {
	run("git", ["switch", "-c", branch], { cwd: repo });
	appendFileSync(join(repo, "file.txt"), `${subject}\n`);
	run("git", ["add", "file.txt"], { cwd: repo });
	run("git", ["commit", "-m", subject], { cwd: repo });
	run("git", ["switch", "main"], { cwd: repo });
}

function revParse(repo, ref) {
	return run("git", ["rev-parse", ref], { cwd: repo }).stdout.trim();
}

function prePushInput(localOid, remoteOid = "0000000000000000000000000000000000000000") {
	return `refs/heads/main ${localOid} refs/heads/main ${remoteOid}\n`;
}

// Exercise the installed hooks; only the expensive task body is a tree/count probe.
function installHooks(repo) {
	for (const file of [".config/hk.pkl", ".config/wt.toml", "scripts/check-commit-message.sh", "scripts/prevent-fixup-merge.sh"]) {
		cpSync(join(testDir, "..", file), join(repo, file));
	}
	mkdirSync(join(repo, ".mise"));
	const pin = readFileSync(join(testDir, "../.mise/config.toml"), "utf8").match(/^hk = .+$/m)[0];
	writeFileSync(join(repo, ".mise/config.toml"), `[tools]
${pin}
[tasks.pre-merge]
run = 'git write-tree >> "$PROBE/calls" && test ! -f "$PROBE/fail"'
`);
	run("git", ["add", ".config", ".mise", "scripts"], { cwd: repo });
	run("git", ["commit", "-m", "install checks"], { cwd: repo });
	const env = {
		WORKTRUNK_CONFIG_PATH: join(repo, ".git/wt.toml"),
		PROBE: join(repo, ".git"),
	};
	writeFileSync(join(env.PROBE, "calls"), "");
	run("mise", ["x", "--", "hk", "install", "--mise"], { cwd: repo });
	return {
		git: (...args) => run("git", args, { cwd: repo, env, allowFailure: true }),
		calls: () => readFileSync(join(env.PROBE, "calls"), "utf8").trim().split("\n").filter(Boolean),
		env,
	};
}

test("Git validates the merge tree once per attempt, blocking main until retry", (t) => {
	const repo = createRepo(t);
	const { git, calls } = installHooks(repo);
	const base = revParse(repo, "main");
	commitOnBranch(repo, "feature", "change");
	assert.deepEqual(calls(), []);

	const tree = revParse(repo, "feature^{tree}");
	const fail = join(repo, ".git/fail");
	writeFileSync(fail, "");
	const merge = () => git("merge", "--no-ff", "--no-edit", "feature");
	const failed = merge();
	assert.notEqual(failed.status, 0, failed.stdout);
	assert.equal(revParse(repo, "main"), base);
	assert.equal(revParse(repo, "MERGE_HEAD"), revParse(repo, "feature"));
	assert.deepEqual(calls(), [tree]);
	assert.equal(git("merge", "--abort").status, 0);
	rmSync(fail);
	const retry = merge();
	assert.equal(retry.status, 0, retry.stderr);
	assert.equal(revParse(repo, "main^{tree}"), tree);
	assert.deepEqual(calls(), [tree, tree]);
});

test("Git rejects incoming fixups before validation only on main merge commits", (t) => {
	const repo = createRepo(t);
	const { git, calls } = installHooks(repo);
	commitOnBranch(repo, "feature", "fixup! normal change");
	const merge = () => git("merge", "--no-ff", "--no-edit", "feature");
	const result = merge();
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /fixup! normal change/);

	// Replay Git's hook with an unreadable second tip, then a fixup on that tip.
	for (const [tip, error] of [["1".repeat(40), /Unable to inspect commits/], [revParse(repo, "feature"), /fixup! normal change/]]) {
		writeFileSync(join(repo, ".git/MERGE_HEAD"), `${revParse(repo, "main")}\n${tip}\n`);
		const check = git("hook", "run", "commit-msg", "--", ".git/MERGE_MSG");
		assert.notEqual(check.status, 0);
		assert.match(check.stderr, error);
	}
	assert.equal(git("merge", "--abort").status, 0);
	assert.equal(git("switch", "-c", "integration").status, 0);
	assert.equal(merge().status, 0);
	assert.equal(git("switch", "main").status, 0);
	assert.equal(git("merge", "--ff-only", "feature").status, 0);
	assert.deepEqual(calls(), []);
});

test("Worktrunk rejects fixups for main and validates a clean feature only once", (t) => {
	if (spawnSync("wt", ["--version"]).error?.code === "ENOENT") return t.skip("Worktrunk not installed");
	const repo = createRepo(t);
	const { calls, env } = installHooks(repo);
	const base = revParse(repo, "main");
	function merge(branch, subject, target = "main") {
		commitOnBranch(repo, branch, subject);
		const cwd = join(repo, ".git", branch);
		run("git", ["worktree", "add", cwd, branch], { cwd: repo });
		return run("wt", ["merge", target, "--no-ff", "--no-commit", "--no-remove", "-y"], { cwd, env, allowFailure: true });
	}
	const rejected = merge("bad", "fixup! change");
	assert.notEqual(rejected.status, 0);
	assert.match(rejected.stderr, /fixup! change/);
	assert.equal(revParse(repo, "main"), base);
	assert.deepEqual(calls(), []);

	const clean = merge("good", "change");
	assert.equal(clean.status, 0, clean.stderr);
	const tree = revParse(repo, "main^{tree}");
	assert.deepEqual(calls(), [tree]);

	run("git", ["branch", "integration"], { cwd: repo });
	const other = merge("other", "fixup! change", "integration");
	assert.equal(other.status, 0, other.stderr);
	assert.deepEqual(calls(), [tree, revParse(repo, "integration^{tree}")]);
});

test("allows a push to main whose new commits do not start with fixup!", (t) => {
	const repo = createRepo(t);
	const remoteOid = revParse(repo, "main");
	commitOnBranch(repo, "feature", "normal change");
	const localOid = revParse(repo, "feature");

	const result = run("sh", [scriptSource, "pre-push"], {
		cwd: repo,
		input: prePushInput(localOid, remoteOid),
	});

	assert.equal(result.status, 0);
	assert.equal(result.stderr, "");
});

test("blocks a push to main whose new commits include a fixup! subject", (t) => {
	const repo = createRepo(t);
	const remoteOid = revParse(repo, "main");
	commitOnBranch(repo, "feature", "fixup! normal change");
	const localOid = revParse(repo, "feature");

	const result = run("sh", [scriptSource, "pre-push"], {
		cwd: repo,
		input: prePushInput(localOid, remoteOid),
		allowFailure: true,
	});

	assert.equal(result.status, 1);
	assert.match(result.stderr, /Refusing to push fixup! commits to main/);
	assert.match(result.stderr, /fixup! normal change/);
});

test("fails closed when the pushed main range cannot be inspected", (t) => {
	const repo = createRepo(t);
	const missingOid = "1111111111111111111111111111111111111111";
	const localOid = revParse(repo, "main");

	const result = run("sh", [scriptSource, "pre-push"], {
		cwd: repo,
		input: prePushInput(localOid, missingOid),
		allowFailure: true,
	});

	assert.equal(result.status, 1);
	assert.match(result.stderr, /Unable to inspect commits for range/);
});
