import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zstdDecompressSync } from "node:zlib";
import { createModels } from "@earendil-works/pi-ai/models";
import { convertToLlm, SessionManager } from "@earendil-works/pi-coding-agent";
import { openCodexAccounts } from "./codex-accounts.ts";

async function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "codex-session-"));
	const repo = join(dir, "project");
	const sessions = join(dir, "sessions");
	mkdirSync(sessions);
	execFileSync("git", ["init", repo], { stdio: "pipe", env: { HOME: dir, PATH: process.env.PATH } });
	const accounts = openCodexAccounts(dir);
	const opened = new Set();
	t.after(() => {
		for (const handle of opened) handle.close();
		accounts.close();
		rmSync(dir, { recursive: true, force: true });
	});
	t.mock.method(globalThis, "fetch", async () => { throw new Error("External traffic disabled"); });
	function login(slot, accountId) {
		const claim = { "https://api.openai.com/auth": { chatgpt_account_id: accountId } };
		const access = `synthetic.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.test`;
		const credential = { type: "oauth", accountId, access, refresh: "synthetic-refresh", expires: Date.now() + 3600000 };
		writeFileSync(join(dir, "codex-accounts", `${slot}.json`), JSON.stringify({ "openai-codex": credential }), { mode: 0o600 });
		return accounts.identity(slot);
	}
	const work = login(accounts.createSlot("Professional"), "work");
	const home = login(accounts.createSlot("Personal"), "home");
	await accounts.setDefault(repo, work);
	const attempts = [];
	const state = { quota: false, cwd: repo };
	function open(manager = SessionManager.create(repo, sessions)) {
		const session = { sessionManager: manager, isIdle: true, isRetrying: false, pendingMessageCount: 0, agent: { hasQueuedMessages: () => false } };
		const handle = accounts.openSession({ session, cwd: () => state.cwd, async fetch(url, init) {
			assert.equal(url, "https://chatgpt.com/backend-api/codex/responses");
			const body = init.headers.get("content-encoding") === "zstd" ? zstdDecompressSync(init.body) : init.body;
			attempts.push([init.headers.get("chatgpt-account-id"), JSON.parse(body).input]);
			if (state.quota) return new Response("quota exhausted", { status: 429 });
			return new Response('data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n', { headers: { "content-type": "text/event-stream" } });
		} });
		opened.add(handle);
		return { ...handle, session, manager };
	}
	const first = open();
	const registry = createModels();
	registry.setProvider(first.provider);
	const [model] = await registry.getAvailable("openai-codex");
	const send = handle => handle.models.completeSimple(model, { messages: convertToLlm(handle.manager.buildSessionContext().messages) }, { maxRetries: 0 });
	return { dir, repo, sessions, work, home, accounts, attempts, state, first, open, send, login, model };
}

const prompt = { role: "user", content: "private project context", timestamp: 1 };
const choose = prefix => ({ select: async (_, choices) => {
	const choice = choices.find(label => label.startsWith(prefix));
	assert.ok(choice, `${prefix} missing from ${choices}`);
	return choice;
} });

test("quota failure → confirmed Personal → default keeps Pi context and never replays or moves another window", async t => {
	const { first, open, home, state, attempts, send } = await fixture(t);
	const other = open();
	await first.activate();
	await other.activate();
	first.manager.appendMessage(prompt);
	other.manager.appendMessage(prompt);
	state.quota = true;
	const failure = await send(first);
	assert.equal(failure.stopReason, "error");
	assert.match(failure.errorMessage, /quota exhausted/);
	state.quota = false;
	await first.switchTo(home.slot, { async select(title, options) {
		for (const disclosure of [/default.*Professional/i, /current.*Professional/i, /proposed.*Personal/i, /this session only/i, /summaries/, /tool results/, /project context/, /proxy.*quota/i]) assert.match(title, disclosure);
		return choose("Switch").select(title, options);
	} });
	assert.equal(attempts.length, 1);
	assert.equal((await send(first)).stopReason, "stop");
	await send(other);
	await first.switchTo("default", choose("Return"));
	await send(first);
	assert.deepEqual(attempts.map(([id]) => id), ["work", "home", "work", "work"]);
	for (const [, input] of attempts) assert.deepEqual(input, attempts[0][1]);
	assert.match(JSON.stringify(attempts[0][1]), /private project context/);
	assert.deepEqual(first.history().map(s => s.source), ["repository", "override", "repository"]);
	assert.doesNotMatch(JSON.stringify(first.history()), /synthetic|private project/);
	assert.doesNotMatch(readFileSync(first.manager.getSessionFile(), "utf8"), /synthetic/);
	first.close();
	const resumed = open(SessionManager.open(first.manager.getSessionFile()));
	await resumed.activate();
	assert.deepEqual(resumed.history(), first.history());
});

async function override(first, home) {
	await first.activate();
	first.manager.appendMessage(prompt);
	await first.switchTo(home.slot, choose("Switch"));
	return first.manager.getSessionFile();
}

test("override resume blocks foreground and background through cancellation; continue and return are explicit", async t => {
	const { first, home, open, send, attempts, model } = await fixture(t);
	const file = await override(first, home);
	first.close();
	const resumed = open(SessionManager.open(file));
	const saved = readFileSync(file, "utf8");
	await assert.rejects(resumed.activate(), /interactively/);
	assert.equal(await resumed.activate({ async select(title, choices) {
		assert.match(title, /Current: Personal/);
		assert.match(title, /default: Professional/);
		assert.equal((await send(resumed)).stopReason, "error");
		await assert.rejects(resumed.run(async () => assert.fail()), /Select/);
		return choose("Cancel").select(title, choices);
	} }), false);
	assert.equal((await resumed.models.complete(model, { messages: [prompt] })).stopReason, "error");
	assert.deepEqual(attempts, []);
	assert.equal(readFileSync(file, "utf8"), saved);
	assert.deepEqual(resumed.history(), first.history());
	await resumed.activate(choose("Continue"));
	await send(resumed);
	resumed.close();
	const again = open(SessionManager.open(file));
	await again.activate(choose("Return"));
	await send(again);
	assert.deepEqual(attempts.map(([id]) => id), ["home", "work"]);
});

test("changed repository default pauses live work; cancellation, override, no default and global changes", async t => {
	const { first, repo, accounts, work, home, send, attempts, open } = await fixture(t);
	await first.activate();
	first.manager.appendMessage(prompt);
	await accounts.setDefault(repo, home);
	assert.equal((await send(first)).stopReason, "error");
	await first.activate(choose("Cancel"));
	assert.equal((await send(first)).stopReason, "error");
	await first.activate(choose("Continue"));
	assert.equal(first.history().at(-1).source, "override");
	await send(first);
	await accounts.setDefault(repo, null);
	await first.activate(choose("Select Personal"));
	await send(first);
	const fresh = open();
	await assert.rejects(fresh.activate(), /interactively/);
	await fresh.activate(choose("Select Professional"));
	await accounts.setDefault(null, work);
	const global = open();
	await global.activate();
	global.manager.appendMessage(prompt);
	await accounts.setDefault(null, home);
	await send(global);
	assert.deepEqual(attempts.map(([id]) => id), ["work", "home", "work"]);
});

test("busy, cancelled, raced and failed writes cannot switch or admit pending work", async t => {
	const { first, send, home, attempts, dir } = await fixture(t);
	await first.activate();
	first.manager.appendMessage(prompt);
	const change = () => first.switchTo(home.slot, choose("Switch"));
	let late;
	await first.run(async () => {
		late = first.bind(() => assert.fail("late quota response"));
		await assert.rejects(change(), /managed work/);
	});
	first.session.pendingMessageCount = 1;
	await assert.rejects(change(), /idle/);
	first.session.pendingMessageCount = 0;
	await assert.rejects(first.switchTo(home.slot, { async select(_, choices) {
		assert.equal((await send(first)).stopReason, "error");
		await assert.rejects(change(), /unavailable/);
		first.session.isRetrying = true;
		return choices[0];
	} }), /idle/);
	first.session.isRetrying = false;
	assert.equal(await first.switchTo(home.slot, choose("Cancel")), false);
	const db = new DatabaseSync(join(dir, "codex-accounts", "policy.sqlite"));
	db.exec("CREATE TRIGGER fail BEFORE UPDATE ON codex_sessions BEGIN SELECT RAISE(ABORT, 'disk full'); END");
	await assert.rejects(change(), /disk full/);
	db.exec("DROP TRIGGER fail");
	db.close();
	assert.equal(first.history().length, 1);
	await send(first);
	await change();
	late();
	await send(first);
	assert.deepEqual(attempts.map(([id]) => id), ["work", "home"]);
});

test("one writer across processes; an explicit fork must confirm inherited context independently", async t => {
	const { first, dir, repo, home, open, send, attempts } = await fixture(t);
	const file = await override(first, home);
	const child = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
		import { SessionManager } from "@earendil-works/pi-coding-agent";
		import { openCodexAccounts } from "./lib/codex-accounts.ts";
		const accounts = openCodexAccounts(process.argv[1]);
		const session = { sessionManager: SessionManager.open(process.argv[2]) };
		try { accounts.openSession({ session, cwd: () => process.argv[3] }); }
		catch (error) { console.log(error.message); }
		accounts.close();
	`, dir, file, repo], { encoding: "utf8", env: { HOME: dir, PATH: process.env.PATH, PI_OFFLINE: "1" } });
	assert.match(child, /already has a writer/);
	let fork;
	assert.throws(() => open(SessionManager.open(file)), error => {
		fork = open(error.fork());
		return /Fork explicitly/.test(error.message);
	});
	await fork.activate(choose("Cancel"));
	assert.equal((await send(fork)).stopReason, "error");
	fork.close();
	await first.switchTo("default", choose("Return"));
	const reopened = open(SessionManager.open(fork.manager.getSessionFile()));
	await assert.rejects(reopened.activate(), /interactively/);
	await reopened.activate(choose("Continue"));
	await send(reopened);
	await send(first);
	assert.deepEqual(attempts.map(([id]) => id), ["home", "work"]);
});

test("tree, compaction, branch summary, reload and path-only fork retain off-branch transitions", async t => {
	const { first, home, open, send, attempts } = await fixture(t);
	const file = await override(first, home);
	const manager = first.manager;
	const user = manager.getEntries().find(e => e.type === "message");
	manager.branch(user.id);
	manager.appendMessage(prompt);
	manager.appendCompaction("short summary", user.id, 100);
	manager.branchWithSummary(user.id, "branch summary");
	await send(first);
	first.close();
	const reload = open(manager);
	await assert.rejects(reload.activate(), /interactively/);
	await reload.activate(choose("Continue"));
	await send(reload);
	const child = SessionManager.open(file);
	child.createBranchedSession(child.getLeafId());
	const branch = open(child);
	await assert.rejects(branch.activate(), /interactively/);
	await branch.activate(choose("Return"));
	assert.deepEqual(branch.history().map(s => s.source), ["repository", "override", "repository"]);
	await send(branch);
	assert.deepEqual(attempts.map(([id]) => id), ["home", "home", "work"]);
});

test("late consent cannot authorize changed identity, policy, transcript or repository", async t => {
	const { first, home, accounts, repo, state, dir, login, attempts, send } = await fixture(t);
	await first.activate();
	first.manager.appendMessage(prompt);
	const race = mutate => first.switchTo(home.slot, { async select(_, options) { await mutate(); return options[0]; } });
	await assert.rejects(race(() => login(home.slot, "replacement")), /identity/);
	login(home.slot, home.accountId);
	await assert.rejects(race(() => first.manager.appendMessage(prompt)), /changed/);
	await assert.rejects(race(() => accounts.setDefault(repo, home)), /selection|changed/);
	assert.equal((await send(first)).stopReason, "error");
	assert.equal(first.history().length, 1);
	state.cwd = join(dir, "unrelated");
	execFileSync("git", ["init", state.cwd], { stdio: "pipe", env: { HOME: dir, PATH: process.env.PATH } });
	await assert.rejects(first.activate(choose("Return")), /repository/);
	assert.deepEqual(attempts, []);
});

test("a transcript deleted after Pi loads it cannot regain authorization from the journal", async t => {
	const { first, open, send, attempts } = await fixture(t);
	await first.activate();
	first.manager.appendMessage(prompt);
	const file = first.manager.getSessionFile();
	const loaded = SessionManager.open(file);
	first.close();
	rmSync(file);
	await assert.rejects(async () => {
		const resumed = open(loaded);
		await resumed.activate();
		await send(resumed);
	}, /lineage/);
	assert.deepEqual(attempts, []);
});

test("deleting an active transcript blocks dispatch even if Pi appends another message", async t => {
	const { first, send, attempts } = await fixture(t);
	await first.activate();
	first.manager.appendMessage(prompt);
	await first.run(async () => {}); // Establish live admission after the first flush.
	rmSync(first.manager.getSessionFile());
	const missing = await send(first);
	first.manager.appendMessage(prompt);
	const partial = await send(first);
	assert.deepEqual(attempts, []);
	assert.equal(missing.stopReason, "error");
	assert.equal(partial.stopReason, "error");
});

test("unflushed setup and in-memory sessions do not require a transcript", async t => {
	const { first, repo, open, send, attempts } = await fixture(t);
	await first.activate();
	first.close();
	const unflushed = open(first.manager);
	await unflushed.activate();
	assert.equal(existsSync(first.manager.getSessionFile()), false);
	first.manager.appendMessage(prompt);
	await send(unflushed);
	const memory = open(SessionManager.inMemory(repo));
	await memory.activate();
	memory.manager.appendMessage(prompt);
	await send(memory);
	assert.deepEqual(attempts.map(([id]) => id), ["work", "work"]);
});

test("a stale writer or a session that gains unowned context cannot silently take the default", async t => {
	const { first, home, open, accounts, send, attempts } = await fixture(t);
	const file = await override(first, home);
	const stale = SessionManager.open(file);
	first.manager.appendMessage(prompt);
	first.close();
	assert.throws(() => open(stale), /lineage/);
	const resumed = open(SessionManager.open(file));
	await accounts.logout(home.slot);
	await resumed.activate({ async select(title, choices) {
		assert.match(title, /Personal.*unavailable/);
		assert.deepEqual(choices.map(c => c.split(" ")[0]), ["Return", "Cancel"]);
		return "Cancel";
	} });
	assert.equal((await send(resumed)).stopReason, "error");
	const legacy = open();
	legacy.manager.appendMessage(prompt);
	await assert.rejects(legacy.activate(), /lineage/);
	assert.deepEqual(attempts, []);
});

test("replaced logins disable continue; legacy, changed and conflicting sessions fail closed", async t => {
	const { first, home, open, send, attempts, login, repo, sessions } = await fixture(t);
	const file = await override(first, home);
	login(home.slot, "replacement");
	assert.equal((await send(first)).stopReason, "error");
	first.close();
	const resumed = open(SessionManager.open(file));
	await resumed.activate({ async select(title, choices) {
		assert.match(title, /restore the original login/);
		assert.ok(!choices.some(option => option.startsWith("Continue")));
		return choose("Return").select(title, choices);
	} });
	await send(resumed);
	resumed.manager.newSession();
	assert.equal((await send(resumed)).stopReason, "error");
	resumed.close();
	const legacy = SessionManager.create(repo, sessions);
	legacy.appendMessage(prompt);
	assert.throws(() => open(legacy), /lineage/);
	const original = readFileSync(file, "utf8");
	const entries = original.trim().split("\n").map(line => JSON.parse(line));
	entries.find(entry => entry.type === "message").parentId = "missing";
	writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
	assert.throws(() => open(SessionManager.open(file)), /lineage/);
	writeFileSync(file, original);
	const changed = SessionManager.open(file);
	changed.appendCustomEntry("mypac.codex-selection", "forged");
	assert.throws(() => open(changed), /lineage/);
	assert.deepEqual(attempts.map(([id]) => id), ["work"]);
});
