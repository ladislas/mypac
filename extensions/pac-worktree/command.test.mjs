import test from "node:test";
import assert from "node:assert/strict";
import extension from "./index.ts";

function harness(respond, ui = {}) {
	const commands = new Map();
	const calls = [];
	const notices = [];
	const events = new Map();
	const pi = {
		registerCommand: (name, command) => commands.set(name, command),
		registerEntryRenderer() {},
		appendEntry: (_type, data) => notices.push([[data.title, data.detail].filter(Boolean).join("\n"), data.tone]),
		on: (name, handler) => events.set(name, handler),
		async exec(command, args, options) {
			calls.push([command, args, options]);
			return { code: 0, stderr: "", stdout: "", ...await respond(command, args, options) };
		},
	};
	extension(pi);
	return { commands, calls, notices, events, run: (args) => commands.get("pac-worktree").handler(args, {
		cwd: "/repo", hasUI: true, mode: "tui",
		ui: { notify: (text, level) => notices.push([text, level]), setWidget() {}, ...ui },
	}) };
}

test("direct issue URLs reject other repositories before Worktrunk mutation", async () => {
	const h = harness((command, args) => {
		assert.equal(command, "gh");
		assert.equal(args[0], "repo");
		return { stdout: "ladislas/mypac\n" };
	});
	await h.run("https://github.com/other/repo/issues/550");
	assert.equal(h.calls.length, 1);
	assert.match(h.notices.at(-1)[0], /Expected ladislas\/mypac.*other\/repo/);
});

test("bare PR number opens the actual checked-out PR head, not an issue-named branch", async () => {
	const h = harness((command, args) => {
		if (command === "gh" && args[0] === "repo") return { stdout: "ladislas/mypac" };
		if (command === "gh") return { stdout: JSON.stringify({ __typename: "PullRequest", number: 551, title: "PR", url: "https://github.com/ladislas/mypac/pull/551", headRefName: "alice/feature/550-legacy", headRepository: { nameWithOwner: "ladislas/mypac" }, headRefOid: "a".repeat(40) }) };
		if (command === "wt" && args[0] === "list") return { stdout: JSON.stringify([{ branch: "alice/feature/550-legacy", path: "/old/path" }]) };
		if (command === "git" && args[0] === "remote") return { stdout: args.length === 1 ? "origin\n" : "https://github.com/ladislas/mypac\n" };
		if (command === "git" && args[0] === "ls-remote") return { stdout: `${"a".repeat(40)}\trefs/heads/alice/feature/550-legacy\n` };
		if (command === "git" && args[0] === "rev-parse") return { stdout: "a".repeat(40) };
		if (command === "git" && args[0] === "check-ref-format") return {};
		if (command === "git" && args[0] === "for-each-ref") return { stdout: "alice/feature/550-legacy\n" };
		throw new Error(`Unexpected ${command} ${args.join(" ")}`);
	});
	await h.run("551");
	assert.match(h.notices.at(-1)[0], /Reused worktree · #551 · alice\/feature\/550-legacy/);
	assert.ok(!h.calls.some(([, args]) => ["switch", "fetch"].includes(args[0])));
});

export { harness };
