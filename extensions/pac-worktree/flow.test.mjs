import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import extension from "./index.ts";
import { buildLaunchCommand } from "./launcher.ts";
import { createSubmission } from "./submission.ts";

// These launch fixtures exercise unmanaged Pi, regardless of the developer's profile.
delete process.env.MYPAC_MANAGED_CODEX;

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
		assert.doesNotMatch(launch(h) ?? h.notices.at(-1).text, /PAC_WORKTREE_\w+=/);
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

function isolatedWorkspace(t) {
	const root = mkdtempSync(join(tmpdir(), "pac-submit-"));
	const path = join(root, "workspace");
	mkdirSync(path);
	const { TMPDIR, TERM_PROGRAM } = process.env;
	process.env.TMPDIR = root;
	process.env.TERM_PROGRAM = "iTerm.app";
	t.after(() => {
		if (TMPDIR === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = TMPDIR;
		if (TERM_PROGRAM === undefined) delete process.env.TERM_PROGRAM;
		else process.env.TERM_PROGRAM = TERM_PROGRAM;
		rmSync(root, { recursive: true, force: true });
	});
	return path;
}

function submissionId(command) {
	assert.doesNotMatch(command, /PAC_WORKTREE_SUBMIT=|PAC_WORKTREE_DRAFT_ISSUE=|--continue|--resume/);
	const match = /\bPAC_WORKTREE_SUBMIT_ID=([a-f0-9-]{36}) /.exec(command);
	assert.ok(match, command);
	return match[1];
}

// Release independent startup handlers together, after each has loaded the extension.
async function startChildren(path, commands) {
	const children = commands.map((command) => {
		const id = submissionId(command);
		const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
			import extension from ${JSON.stringify(new URL("./index.ts", import.meta.url).href)};
			let start;
			const sent = [];
			extension({
				registerCommand() {}, registerEntryRenderer() {}, appendEntry() {},
				on(name, handler) { if (name === "session_start") start = handler; },
				getCommands: () => [{ name: "pac-lwot", source: "prompt" }],
				sendUserMessage: (...args) => sent.push(args),
			});
			process.once("message", async () => {
				await start({ reason: "startup" }, { mode: "tui", cwd: process.cwd(), sessionManager: { getBranch: () => [] } });
				process.send(sent);
			});
			process.send("ready");
		`], { cwd: path, env: { ...process.env, PAC_WORKTREE_SUBMIT_ID: id }, stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 15000 });
		const exit = once(child, "exit");
		const ready = Promise.race([once(child, "message"), exit]).then(([message]) => assert.equal(message, "ready"));
		return { child, ready, exit };
	});
	await Promise.all(children.map(({ ready }) => ready));
	const results = await Promise.all(children.map(async ({ child, exit }) => {
		const result = Promise.race([once(child, "message"), exit]);
		child.send("start");
		assert.deepEqual(await exit, [0, null]);
		const [sent] = await result;
		assert.ok(Array.isArray(sent));
		return sent;
	}));
	return results.flat();
}

for (const race of [false, true]) {
	test(`one-go timeout: ${race ? "concurrent automatic and recovery" : "sequential reuse"} submits once`, async (t) => {
		const path = isolatedWorkspace(t);
		const h = setup({ entries: [{ branch: legacy, path }], launchError: "timeout" });
		await h.run("551", "pac-lwot-worktree");
		const recovery = h.notices.at(-1).text.split("\n").at(-1);
		const automatic = launch(h) ?? buildLaunchCommand(path, {
			mode: "new", submit: { id: submissionId(recovery), extension: fileURLToPath(new URL("./index.ts", import.meta.url)) },
		});
		assert.equal(submissionId(automatic), submissionId(recovery));
		for (const command of [automatic, recovery]) {
			const prompt = `/pac-lwot ${pr}`;
			assert.ok(!command.includes(prompt) && !command.includes(Buffer.from(prompt).toString("base64")));
		}
		const sent = race ? await startChildren(path, [automatic, recovery, recovery, automatic])
			: [...await startChildren(path, [automatic]), ...await startChildren(path, [recovery])];
		assert.deepEqual(sent, [[`/pac-lwot ${pr}`, { expandPromptTemplates: true }]]);
	});
}

function startup(h, id) {
	process.env.PAC_WORKTREE_SUBMIT_ID = id;
	return h.events.get("session_start")({ reason: "startup" }, h.ctx);
}

test("identical explicit retries can each submit once, in either order", async (t) => {
	const path = isolatedWorkspace(t);
	const h = setup({ entries: [{ branch: legacy, path }], launchError: "timeout" });
	h.ctx.cwd = path;
	const invoke = async () => {
		await h.run("551", "pac-lwot-worktree");
		return submissionId(h.notices.at(-1).text.split("\n").at(-1));
	};
	for (const reverse of [false, true]) {
		const ids = [await invoke(), await invoke()];
		assert.notEqual(ids[0], ids[1]);
		if (reverse) ids.reverse();
		for (const id of ids) {
			const before = h.sent.length;
			await startup(h, id);
			await startup(h, id);
			assert.equal(h.sent.length, before + 1);
		}
	}
});

const submissionFile = (id) => join(tmpdir(), `pac-worktree-${process.getuid()}`, id);

test("legacy handoffs cannot submit but expire alongside current handoffs without disturbing pending work", async (t) => {
	const h = setup();
	h.ctx.cwd = isolatedWorkspace(t);
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const create = () => createSubmission(h.ctx.cwd, `/pac-lwot ${pr}`);
	const expired = create(), interrupted = create(), lastChance = create();
	const legacy = create();
	const record = JSON.parse(readFileSync(submissionFile(legacy), "utf8"));
	delete record.policy;
	writeFileSync(submissionFile(legacy), JSON.stringify(record));
	await startup(h, legacy);
	assert.deepEqual(h.sent, []);
	const claimed = `${submissionFile(interrupted)}.claimed`;
	renameSync(submissionFile(interrupted), claimed);
	now += 299_999;
	const pending = create();
	assert.ok(existsSync(submissionFile(legacy)));
	await startup(h, lastChance);
	assert.equal(h.sent.length, 1);
	now++;
	await startup(h, expired);
	assert.equal(h.sent.length, 1);
	create();
	assert.equal(existsSync(submissionFile(expired)), false);
	assert.equal(existsSync(claimed), false);
	assert.equal(existsSync(submissionFile(legacy)), false);
	await startup(h, pending);
	assert.equal(h.sent.length, 2);
});

test("failed sends never restore a consumed authorization", async (t) => {
	const h = setup();
	h.ctx.cwd = isolatedWorkspace(t);
	const id = createSubmission(h.ctx.cwd, `/pac-lwot ${pr}`);
	h.pi.sendUserMessage = () => {
		assert.equal(existsSync(submissionFile(id)), false);
		throw new Error("interrupted send");
	};
	assert.throws(() => startup(h, id), /interrupted send/);
	await startup(h, id);
});

test("malformed, missing, non-private and unclaimable handoffs never submit", async (t) => {
	const h = setup();
	h.ctx.cwd = isolatedWorkspace(t);
	const create = (prompt = `/pac-lwot ${pr}`) => createSubmission(h.ctx.cwd, prompt);
	const id = create();
	const file = submissionFile(id);
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.equal(statSync(dirname(file)).mode & 0o777, 0o700);
	await startup(h, `../pac-worktree-${process.getuid()}/${id}`);
	await startup(h, "00000000-0000-4000-8000-000000000000");
	for (const prompt of ["/other", "/pac-lwot not-a-target", `/pac-lwot ${pr}\0`]) await startup(h, create(prompt));
	const malformed = create();
	writeFileSync(submissionFile(malformed), "{");
	await startup(h, malformed);
	chmodSync(file, 0o644);
	await startup(h, id);
	chmodSync(file, 0o600);
	mkdirSync(`${file}.claimed`);
	await startup(h, id);
	assert.equal(h.sent.length, 0);
	chmodSync(dirname(file), 0o755);
	assert.throws(() => create(), /Unsafe worktree handoff directory/);
});

test("one-go preserves quoted multiline context and starts new; ordinary launch stays draft-only", async (t) => {
	const path = isolatedWorkspace(t);
	const args = `"\n551\nTwo  spaces; 'quoted' $HOME\n"`;
	for (const oneGo of [false, true]) {
		const h = setup({ heads: { [legacy]: tip }, entries: oneGo ? [{ branch: legacy, path }] : [] });
		await h.run(oneGo ? args : "551", oneGo ? "pac-lwot-worktree" : "pac-worktree");
		const command = launch(h) ?? h.notices.at(-1).text;
		if (oneGo) {
			h.ctx.cwd = path;
			await startup(h, submissionId(command));
			assert.deepEqual(h.sent, [[`/pac-lwot "\n${pr}\nTwo  spaces; 'quoted' $HOME\n"`, { expandPromptTemplates: true }]]);
		} else {
			assert.match(command, /PAC_WORKTREE_DRAFT_ISSUE=.*\/pull\/551/);
			assert.doesNotMatch(command, /PAC_WORKTREE_SUBMIT(?:_ID)?=/);
		}
	}
});

test("one-go never dispatches scratch or menu commands", async () => {
	const h = setup();
	await h.run("scratch benchmark", "pac-lwot-worktree");
	assert.equal(h.calls.length, 0);
	assert.match(h.notices.at(-1).text, /Usage: \/pac-lwot-worktree/);
});

test("startup clears legacy and ineligible handoffs without consuming a valid ID", async (t) => {
	const h = setup();
	const texts = [];
	h.ctx.ui.setEditorText = (text) => texts.push(text);
	const start = (reason) => h.events.get("session_start")({ reason }, h.ctx);
	process.env.PAC_WORKTREE_DRAFT_ISSUE = issue;
	await start("startup");
	assert.deepEqual(texts, [`/pac-lwot ${issue}`]);
	assert.equal(h.sent.length, 0);
	const prompt = `/pac-lwot ${pr}`;
	process.env.PAC_WORKTREE_SUBMIT = Buffer.from(prompt).toString("base64");
	await start("startup");
	assert.equal(process.env.PAC_WORKTREE_SUBMIT, undefined);
	assert.equal(h.sent.length, 0);
	const path = isolatedWorkspace(t);
	const id = createSubmission(path, prompt);
	const attempt = async (reason = "startup") => {
		process.env.PAC_WORKTREE_SUBMIT_ID = id;
		await start(reason);
		assert.equal(process.env.PAC_WORKTREE_SUBMIT_ID, undefined);
		assert.equal(process.env.PAC_WORKTREE_SUBMIT, undefined);
	};
	h.ctx.cwd = join(tmpdir(), "other-workspace");
	mkdirSync(h.ctx.cwd);
	await attempt();
	h.ctx.cwd = path;
	process.env.PAC_WORKTREE_SUBMIT = Buffer.from(prompt).toString("base64");
	await attempt();
	for (const reason of ["reload", "resume", "new", "fork"]) await attempt(reason);
	h.ctx.mode = "rpc";
	await attempt();
	h.ctx.mode = "tui";
	h.ctx.sessionManager.getBranch = () => [{ type: "message" }];
	await attempt();
	h.ctx.sessionManager.getBranch = () => [];
	const template = h.pi.getCommands()[0];
	for (const commands of [[], [template, template], [{ ...template, source: "extension" }]]) {
		h.pi.getCommands = () => commands;
		await attempt();
	}
	assert.equal(h.sent.length, 0);
	assert.match(h.notices.at(-1).text, /Nothing was submitted/);
	h.pi.getCommands = () => [template];
	await attempt();
	await attempt();
	assert.deepEqual(h.sent, [[prompt, { expandPromptTemplates: true }]]);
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
