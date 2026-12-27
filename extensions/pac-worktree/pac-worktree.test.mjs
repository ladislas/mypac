import test from "node:test";
import assert from "node:assert/strict";
import { findWorktreeByBranch, formatCurrentWorktreeStatus, formatWorktreeList, parseGitHubTarget, parseWorktrunkList } from "./helpers.ts";

test("parses numbers and distinguishes GitHub issue and PR URLs", () => {
	assert.deepEqual(parseGitHubTarget("85"), { kind: "number", number: 85 });
	for (const resource of ["issues", "pull"]) {
		assert.deepEqual(parseGitHubTarget(`https://github.com/ladislas/mypac/${resource}/85`), {
			kind: "url", owner: "ladislas", repo: "mypac", number: 85, resource,
		});
	}
	assert.equal(parseGitHubTarget("https://example.com/ladislas/mypac/issues/85"), null);
});

test("parses and renders Worktrunk list and status details", () => {
	const entries = parseWorktrunkList(JSON.stringify([
		{
			branch: "ladislas/feature/270-work",
			path: "/repo/.worktrees/270-work",
			is_current: true,
			commit: { short_sha: "abc1234", message: "Add worktree commands" },
			working_tree: { staged: false, modified: true, untracked: true, renamed: false, deleted: false, diff: { added: 3, deleted: 1 } },
			main_state: "ahead",
			main: { ahead: 1, behind: 0 },
		},
		{ branch: "main", path: "/repo", is_main: true },
	]));
	assert.equal(findWorktreeByBranch(entries, "main").path, "/repo");
	assert.match(formatWorktreeList(entries), /ladislas\/feature\/270-work \(current\)[\s\S]*main \(main\)/);
	assert.equal(formatCurrentWorktreeStatus(entries), [
		"Current Worktrunk worktree:",
		"Branch: ladislas/feature/270-work",
		"Path: /repo/.worktrees/270-work",
		"Main: ahead 1, behind 0, state: ahead",
		"Commit: abc1234 - Add worktree commands",
		"Dirty: modified, untracked (+3/-1)",
	].join("\n"));
});
