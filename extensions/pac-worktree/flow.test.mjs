import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import extension from "./index.ts";
import { buildLaunchCommand } from "./launcher.ts";

const repo = "ladislas/mypac";
const issue = `https://github.com/${repo}/issues/550`;
const pr = `https://github.com/${repo}/pull/551`;
const legacy = "alice/feature/550-legacy_title";
const tip = "a".repeat(40);
const nodes = (nodes) => ({ nodes, pageInfo: { hasNextPage: false } });

function setup({ entries = [], branches = [], heads = {}, linked = [], labels = [], headRepo = repo, prHead = legacy, approvals = { state: "approved", commands: [] }, switchError, launchError } = {}) {
	const calls = [], notices = [], commands = new Map(), events = new Map(), sent = [], entriesWritten = [];
	let created;
	const pi = {
		registerCommand: (name, command) => commands.set(name, command),
		registerEntryRenderer() {},
		appendEntry: (type, entry) => {
			entriesWritten.push([type, entry]);
			notices.push({ text: [entry.title, entry.detail].filter(Boolean).join("\n"), level: entry.tone });
		},
		on: (name, handler) => events.set(name, handler),
		getCommands: () => [{ name: "pac-lwot", source: "prompt" }],
		sendUserMessage: (...args) => sent.push(args),
		async exec(command, args) {
			calls.push([command, args]);
			const success = (stdout = "") => ({ code: 0, stderr: "", stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout) });
			const fail = (stderr) => ({ code: 1, stderr, stdout: "" });
			if (command === "gh" && args[0] === "repo") return success(repo);
			if (command === "gh" && args[0] === "api") return success(args.includes("number=551") ? {
				__typename: "PullRequest", number: 551, title: "Implementation", url: pr, headRefName: prHead, headRepository: { nameWithOwner: headRepo }, headRefOid: tip,
			} : {
				__typename: "Issue", number: 550, title: "A changed title", url: issue, labels: nodes(labels), linkedBranches: nodes([]),
				closedByPullRequestsReferences: nodes(linked.map((headRefName) => ({ headRefName, headRepository: { nameWithOwner: repo } }))),
			});
			if (command === "git") {
				if (args[0] === "for-each-ref") return success([...branches, ...entries.map(({ branch }) => branch)].join("\n"));
				if (args[0] === "remote") return success(args.length === 1 ? "origin\n" : `https://github.com/${repo}.git\n`);
				if (args[0] === "ls-remote") return success(args.includes("--symref") ? `ref: refs/heads/trunk\tHEAD\n${tip}\tHEAD\n` : Object.entries(heads).map(([branch, sha]) => `${sha}\trefs/heads/${branch}`).join("\n"));
				if (args[0] === "rev-parse") return success(tip);
				if (args[0] === "rev-list") return success("2\t3\n");
				if (["check-ref-format", "branch", "fetch"].includes(args[0])) return success();
			}
			if (command === "wt") {
				if (args[0] === "list") return success(created ? [...entries, created] : entries);
				if (args[0] === "config") return success(approvals);
				if (args[0] === "switch") {
					if (switchError) return fail(switchError);
					const branch = args.at(-1), path = `/tmp/my 'worktrees/${branch.replaceAll("/", "-")}`;
					created = { branch, path };
					return success({ ...created, action: "created", created_branch: args.includes("--create") });
				}
			}
			if (command === "/usr/bin/osascript") return launchError ? fail(launchError) : success();
			throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
		},
	};
	extension(pi);
	const ctx = { cwd: "/repo", mode: "tui", hasUI: true, sessionManager: { getBranch: () => [] }, ui: { notify: (text, level) => notices.push({ text, level }), setWidget() {} } };
	return { calls, notices, commands, events, pi, ctx, sent, entriesWritten, run: (args, name = "pac-worktree") => commands.get(name).handler(args, ctx) };
}

const switches = (h) => h.calls.filter(([cmd, args]) => cmd === "wt" && args[0] === "switch").map(([, args]) => args);
const launch = (h) => h.calls.find(([cmd]) => cmd === "/usr/bin/osascript")?.[1].at(-1);

for (const branch of [legacy, "ladislas/feature/550", "ladislas/release/550-original"]) {
	test(`issue reopens ${branch} despite title, override and unrelated numeric branch`, async () => {
		const h = setup({ entries: [{ branch, path: "/old/path" }], branches: ["ladislas/feature/5500-other", "ladislas/chore/550-other"] });
		await h.run(`${issue} --type bugfix`);
		assert.match(h.notices.at(-1).text, /Reused worktree/);
		assert.equal(switches(h).length, 0);
	});
}

for (const input of ["551", "pr 551", pr, "550"]) {
	test(`${input} converges on a published exact branch from a different machine`, async () => {
		const h = setup({ heads: { [legacy]: tip }, linked: [legacy] });
		await h.run(input);
		assert.match(h.notices.at(-1).text, /Created worktree/);
		const approval = h.calls.findIndex(([cmd, args]) => cmd === "wt" && args[0] === "config");
		const fetch = h.calls.findIndex(([cmd, args]) => cmd === "git" && args[0] === "fetch" && args.at(-1) === `refs/heads/${legacy}:refs/remotes/origin/${legacy}`);
		const tracking = h.calls.findIndex(([cmd, args]) => cmd === "git" && args.join(" ") === `branch --track -- ${legacy} refs/remotes/origin/${legacy}`);
		assert.ok(approval >= 0 && approval < fetch && fetch < tracking);
		assert.equal(switches(h)[0].at(-1), legacy);
		assert.equal(switches(h)[0].includes("--create"), false);
	});
}

for (const input of ["550", "branch ladislas/feature/550", "551"]) {
	test(`${input} applies the short path to a new worktree even when the branch exists`, async () => {
		const branch = "ladislas/feature/550";
		const h = setup(input === "551" ? { prHead: branch, heads: { [branch]: tip } } : { branches: [branch] });
		await h.run(input);
		assert.ok(switches(h)[0].includes("--config-set"));
		assert.equal(switches(h)[0].at(-1), branch);
		assert.ok(!switches(h)[0].includes("--create"));
	});
}

test("explicit GitHub associations reuse a remote branch without a numeric name", async () => {
	const h = setup({ heads: { "some-actual-head": tip }, linked: ["some-actual-head"] });
	await h.run("550");
	assert.equal(switches(h)[0].at(-1), "some-actual-head");
});

test("ambiguous issue reports candidates without mutation; direct PR selects its own head", async () => {
	const h = setup({ branches: ["ladislas/bugfix/550-other"], heads: { [legacy]: tip } });
	await h.run("550");
	assert.match(h.notices.at(-1).text, /Multiple branches.*550-other.*550-legacy/);
	assert.equal(switches(h).length, 0);
	await h.run(pr);
	assert.equal(switches(h)[0].at(-1), legacy);
});

test("duplicate checkouts require an explicit path through open", async () => {
	const h = setup({ entries: [{ branch: legacy, path: "/old/path" }, { branch: legacy, path: "/alternate/path" }] });
	await h.run(`branch ${legacy}`);
	assert.match(h.notices.at(-1).text, /Multiple worktrees.*open to choose by path/);
	assert.equal(switches(h).length, 0);
	assert.equal(launch(h), undefined);
});

test("divergence is reported without updating an existing worktree", async () => {
	const h = setup({ entries: [{ branch: legacy, path: "/old/path" }], heads: { [legacy]: "b".repeat(40) } });
	await h.run(pr);
	assert.match(h.notices.at(-1).text, /ahead 2, behind 3.*left unchanged/);
	assert.ok(!h.calls.some(([, args]) => ["fetch", "branch", "switch", "merge", "rebase", "reset"].includes(args[0])));
});

test("fork PR fails without fetch or worktree mutation", async () => {
	const h = setup({ headRepo: "fork/mypac", heads: { [legacy]: tip } });
	await h.run(pr);
	assert.match(h.notices.at(-1).text, /Fork PRs/);
	assert.equal(h.calls.length, 2);
});

for (const [input, labels, expected] of [["550", [], "feature"], ["550", [{ name: "bug" }], "bugfix"], ["550 --type release", [{ name: "bug" }], "release"]]) {
	test(`${input}, labels ${JSON.stringify(labels)} creates a short ${expected} branch`, async () => {
		const h = setup({ labels, branches: ["ladislas/feature/5500-other"] });
		await h.run(input);
		assert.equal(switches(h)[0].at(-1), `ladislas/${expected}/550`);
		assert.ok(switches(h)[0].includes("--config-set"));
		assert.match(h.notices.at(-1).text, new RegExp(`Created worktree · #550 · ladislas/${expected}/550`));
	});
}

for (const input of ["scratch", "scratch headroom-benchmark"]) {
	test(`${input} fetches the remote default and creates a fresh blank workspace`, async () => {
		const h = setup();
		await h.run(input);
		assert.match(switches(h)[0].at(-1), /ladislas\/feature\/scratch-(headroom-benchmark|[a-f0-9-]{12})/);
		assert.equal(switches(h)[0][switches(h)[0].indexOf("--base") + 1], "refs/remotes/origin/trunk");
		assert.ok(h.calls.some(([cmd, args]) => cmd === "git" && args[0] === "fetch" && args.at(-1) === "refs/heads/trunk:refs/remotes/origin/trunk"));
		assert.doesNotMatch(launch(h) ?? h.notices.at(-1).text, /PAC_WORKTREE/);
	});
}

test("scratch never reuses a like-named branch", async () => {
	const h = setup({ branches: ["ladislas/feature/scratch-benchmark"] });
	await h.run("scratch benchmark");
	assert.match(h.notices.at(-1).text, /already exists/);
	assert.equal(switches(h).length, 0);
});

for (const approvals of [{ state: "approval_required", commands: [{ template: "npm ci", approved: false }] }, { state: "unknown", commands: [] }]) {
	test(`approval check fails closed for ${approvals.state}`, async () => {
		const h = setup({ approvals, heads: { [legacy]: tip } });
		await h.run(pr);
		assert.ok(!h.calls.some(([, args]) => ["fetch", "branch", "switch"].includes(args[0])));
		assert.equal(h.notices.at(-1).level, "error");
	});
}

test("the live TUI indicates active and completed steps and clears after an error", async () => {
	const h = setup({ switchError: "npm ci failed" });
	const updates = [];
	const theme = { fg: (role, text) => `[${role}]${text}`, bold: (text) => text };
	h.ctx.ui.setWidget = (_key, render) => updates.push(render?.(null, theme).render(100).join("\n"));
	await h.run("550");
	assert.match(updates[0], /\[text\]●.*Resolve GitHub target #550/);
	assert.match(updates[1], /\[success\]✓.*Resolve GitHub target #550[\s\S]*●.*Find implementation branch/);
	assert.match(updates.at(-2), /\[success\]✓.*Check setup hook approvals[\s\S]*●.*Create worktree and run setup hooks/);
	assert.equal(updates.at(-1), undefined);
	assert.equal(h.entriesWritten.length, 1);
	assert.equal(h.entriesWritten[0][1].tone, "error");
});

test("failed setup reports hook stderr and never launches Pi", async () => {
	const h = setup({ switchError: "npm ci failed" });
	await h.run("550");
	assert.match(h.notices.at(-1).text, /worktree may remain[\s\S]*npm ci failed/);
	assert.equal(launch(h), undefined);
});

for (const input of ["0", "-1", "9007199254740992", "550 --type nope", "550 extra", `${issue}/extra`, "branch --evil"]) {
	test(`invalid input ${input} makes no external calls`, async () => {
		const h = setup(); await h.run(input);
		assert.equal(h.calls.length, 0);
		assert.equal(h.notices.at(-1).level, "error");
	});
}

for (const input of ["list", "ls", "status"]) {
	test(`${input} stays read-only`, async () => {
		const h = setup({ entries: [{ branch: "main", path: "/repo", is_current: true }] });
		await h.run(input);
		assert.deepEqual(h.calls, [["wt", ["list", "--format=json", "--config-set", "list.json-schema=1"]]]);
	});
}

test("menu offers all workspace modes and dispatches a selected PR", async () => {
	const h = setup({ heads: { [legacy]: tip } });
	h.ctx.ui.select = async (_title, choices) => { assert.deepEqual(choices, ["Issue", "PR", "Scratch", "Branch", "Open", "List", "Status"]); return "PR"; };
	h.ctx.ui.input = async () => "551";
	await h.run("");
	assert.equal(switches(h)[0].at(-1), legacy);
});

test("completion is contextual for branch types and launch modes", () => {
	const complete = setup().commands.get("pac-worktree").getArgumentCompletions;
	const values = (prefix) => complete(prefix)?.map(({ value }) => value);
	assert.deepEqual(values("550 --type b"), ["550 --type bugfix"]);
	assert.deepEqual(values(`${pr} --re`), [`${pr} --resume`]);
	assert.deepEqual(values("branch my-branch --c"), ["branch my-branch --continue"]);
	assert.equal(values(`${pr} --type`), undefined);
});

test("open uses history only from the selected cwd and skips the mode picker for explicit flags", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pac-open-"));
	const path = join(directory, "with 'history");
	const agent = join(directory, "sessions");
	const old = process.env.PI_CODING_AGENT_SESSION_DIR;
	process.env.PI_CODING_AGENT_SESSION_DIR = agent;
	try {
		const session = SessionManager.create(path, agent);
		session.appendMessage({ role: "user", content: "previous", timestamp: 1 });
		session.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 2 });
		for (const [input, target, expected, pick] of [["open", path, "resume", true], ["open --continue", path, "continue", false], ["open", join(directory, "elsewhere"), "new", false]]) {
			const h = setup({ entries: [{ branch: "previous", path: target }] });
			h.ctx.ui.select = async (title, items) => {
				if (title === "Open worktree") { assert.match(items[0], /previous/); return items[0]; }
				assert.equal(pick, true);
				return "Choose a previous session";
			};
			await h.run(input);
			const automatic = launch(h);
			assert.equal(automatic ?? h.notices.at(-1).text.split("\n").at(-1), buildLaunchCommand(target, { mode: expected }, !automatic));
			assert.equal(switches(h).length, 0);
		}
	} finally {
		if (old === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
		else process.env.PI_CODING_AGENT_SESSION_DIR = old;
		rmSync(directory, { recursive: true, force: true });
	}
});

test("one-go preserves quoted multiline context and starts new; ordinary launch stays draft-only", async () => {
	const args = `"\n551\nTwo  spaces; 'quoted' $HOME\n"`;
	for (const oneGo of [false, true]) {
		const h = setup({ heads: { [legacy]: tip }, entries: oneGo ? [{ branch: legacy, path: "/old/path" }] : [] });
		await h.run(oneGo ? args : "551", oneGo ? "pac-lwot-worktree" : "pac-worktree");
		const command = launch(h) ?? h.notices.at(-1).text;
		if (oneGo) {
			const token = /PAC_WORKTREE_SUBMIT=([a-zA-Z0-9+/=]+)/.exec(command)?.[1];
			assert.equal(Buffer.from(token, "base64").toString(), `/pac-lwot "\n${pr}\nTwo  spaces; 'quoted' $HOME\n"`);
			assert.doesNotMatch(command, /--continue|--resume|PAC_WORKTREE_DRAFT/);
		} else {
			assert.match(command, /PAC_WORKTREE_DRAFT_ISSUE=.*\/pull\/551/);
			assert.doesNotMatch(command, /PAC_WORKTREE_SUBMIT/);
		}
	}
});

test("one-go never dispatches scratch or menu commands", async () => {
	const h = setup();
	await h.run("scratch benchmark", "pac-lwot-worktree");
	assert.equal(h.calls.length, 0);
	assert.match(h.notices.at(-1).text, /Usage: \/pac-lwot-worktree/);
});

test("child startup consumes handoff once; reload and missing prompt cannot submit", async () => {
	const h = setup();
	const texts = [];
	h.ctx.ui.setEditorText = (text) => texts.push(text);
	const start = (reason) => h.events.get("session_start")({ reason }, h.ctx);
	process.env.PAC_WORKTREE_DRAFT_ISSUE = issue;
	await start("startup");
	assert.deepEqual(texts, [`/pac-lwot ${issue}`]);
	assert.equal(h.sent.length, 0);
	const prompt = `/pac-lwot ${pr}`;
	const submit = () => { process.env.PAC_WORKTREE_SUBMIT = Buffer.from(prompt).toString("base64"); };
	submit(); await start("startup"); await start("startup");
	submit(); await start("reload");
	h.pi.getCommands = () => [];
	submit(); await start("startup");
	assert.deepEqual(h.sent, [[prompt, { expandPromptTemplates: true }]]);
	assert.match(h.notices.at(-1).text, /Nothing was submitted/);
	assert.equal(process.env.PAC_WORKTREE_SUBMIT, undefined);
});

test("launch failure retains workspace and reports exact single-line recovery", { skip: process.platform !== "darwin" }, async () => {
	const previous = process.env.TERM_PROGRAM;
	process.env.TERM_PROGRAM = "iTerm.app";
	try {
		const h = setup({ launchError: "Automation denied", entries: [{ branch: legacy, path: "/old/path" }] });
		await h.run(`branch ${legacy} --resume`);
		const text = h.notices.at(-1).text;
		assert.match(text, /Automation denied[\s\S]*Worktree retained/);
		assert.equal(text.split("\n").at(-1), buildLaunchCommand("/old/path", { mode: "resume" }, true));
	} finally {
		if (previous === undefined) delete process.env.TERM_PROGRAM;
		else process.env.TERM_PROGRAM = previous;
	}
});
