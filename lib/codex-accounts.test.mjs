import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openCodexAccounts } from "./codex-accounts.ts";

// Exercise Pi's device flow and refresh implementation without opening a browser or leaving the process.
function oauth(accountId, lifetime = 3600, generation = "first") {
	const claim = { "https://api.openai.com/auth": { chatgpt_account_id: accountId } };
	const access_token = `synthetic.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.${generation}`;
	return Response.json({ access_token, refresh_token: `synthetic-refresh-${generation}`, expires_in: lifetime });
}

const interaction = { signal: new AbortController().signal, prompt: async () => "device_code", notify() {} };

function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "codex-accounts-"));
	const ambient = join(dir, "auth.json");
	const unrelated = JSON.stringify({ other: { type: "api_key", key: "!never-run-this" } });
	writeFileSync(ambient, unrelated);
	const accounts = openCodexAccounts(dir);
	t.after(() => { accounts.close(); rmSync(dir, { recursive: true, force: true }); });
	const state = { account: "work", lifetime: 3600 };
	t.mock.method(globalThis, "fetch", async (url, init) => {
		switch (new URL(url).pathname) {
			case "/api/accounts/deviceauth/usercode": return Response.json({ device_auth_id: "device", user_code: "code", interval: 1 });
			case "/api/accounts/deviceauth/token": return Response.json({ authorization_code: "code", code_verifier: "test" });
			case "/oauth/token":
				if (init.body.get("grant_type") === "refresh_token") return state.refresh();
				return oauth(state.account, state.lifetime);
			default: throw new Error("Unexpected request");
		}
	});
	const store = slot => join(dir, "codex-accounts", `${slot}.json`);
	return { accounts, dir, ambient, unrelated, state, store };
}

test("private native slots keep parallel logins separate and expose only pinned identities", async t => {
	const { accounts, dir, ambient, unrelated, state, store } = fixture(t);
	const a = accounts.createSlot("Professional");
	const b = accounts.createSlot("Personal");
	assert.notEqual(a, b);
	assert.throws(() => accounts.createSlot("Professional"));
	const work = await accounts.login(a, interaction);
	state.account = "home";
	const home = await accounts.login(b, interaction);
	assert.deepEqual(work, { slot: a, accountId: "work" });
	assert.deepEqual(home, { slot: b, accountId: "home" });
	const second = openCodexAccounts(dir);
	t.after(() => second.close());
	assert.deepEqual(second.slots(), [{ slot: a, name: "Professional" }, { slot: b, name: "Personal" }]);
	await Promise.all([second.verify(work), accounts.verify(home)]);
	for (const path of [join(dir, "codex-accounts"), store(a), store(b)]) assert.equal(statSync(path).mode & 0o077, 0);
	await accounts.logout(a);
	await assert.rejects(second.verify(work), /login/i);
	await second.verify(home);
	assert.equal(readFileSync(ambient, "utf8"), unrelated);
});

function repository(dir) {
	const repo = join(dir, "project");
	const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe", env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" } });
	git("init", repo);
	git("-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init");
	return { repo, git };
}

test("linked worktrees share revisioned defaults; unbind retains history and clones remain independent", async t => {
	const { accounts, dir, state } = fixture(t);
	const { repo, git } = repository(dir);
	const linked = join(dir, "linked");
	const clone = join(dir, "clone");
	git("-C", repo, "worktree", "add", "--detach", linked);
	git("clone", "--local", repo, clone);
	mkdirSync(join(linked, "sub"));
	const alias = join(dir, "alias");
	symlinkSync(join(linked, "sub"), alias);
	const work = await accounts.login(accounts.createSlot("Work"), interaction);
	state.account = "home";
	const personal = await accounts.login(accounts.createSlot("Home"), interaction);
	await assert.rejects(accounts.resolveDefault(alias), /select/i);
	assert.equal(await accounts.setDefault(null, personal), 1);
	await assert.rejects(accounts.resolveDefault(dir), /repository/i);
	assert.equal(await accounts.setDefault(repo, work), 1);
	const selected = await accounts.resolveDefault(alias);
	assert.deepEqual(selected, { ...work, repository: realpathSync(join(repo, ".git")), repositoryRevision: 1, source: "repository", revision: 1 });
	assert.equal((await accounts.resolveDefault(clone)).slot, personal.slot);
	assert.equal(await accounts.setDefault(alias, null), 2);
	assert.deepEqual(await accounts.resolveDefault(repo), { ...personal, repository: selected.repository, repositoryRevision: 2, source: "global", revision: 1 });
	assert.equal(await accounts.setDefault(repo, work), 3);
	assert.equal(await accounts.setDefault(null, null), 2);
	await assert.rejects(accounts.resolveDefault(clone), /select/i);
	assert.equal((await accounts.resolveDefault(linked)).revision, 3);
	const policy = join(dir, "codex-accounts", "policy.sqlite");
	assert.equal(statSync(policy).mode & 0o077, 0);
	assert.ok(!readFileSync(policy).includes("synthetic"));
});

test("a replaced, logged-out or ambiguous configured identity never falls back to global", async t => {
	const { accounts, dir, state, ambient, store, unrelated } = fixture(t);
	const { repo } = repository(dir);
	const work = await accounts.login(accounts.createSlot("Work"), interaction);
	await accounts.setDefault(repo, work);
	state.account = "home";
	const home = await accounts.login(accounts.createSlot("Home"), interaction);
	await accounts.setDefault(null, home);
	const replacement = await accounts.login(work.slot, interaction);
	await assert.rejects(accounts.resolveDefault(repo), /identity changed/i);
	await assert.rejects(accounts.setDefault(repo, work), /identity changed/i);
	await accounts.setDefault(repo, replacement);
	for (const data of ['{"openai-codex":null}', '{"secret":"synthetic-refresh"', '[]']) {
		writeFileSync(ambient, data);
		await assert.rejects(accounts.resolveDefault(repo), /ambient.*logout/i);
		assert.equal(readFileSync(ambient, "utf8"), data);
	}
	writeFileSync(ambient, unrelated);
	assert.equal((await accounts.resolveDefault(repo)).revision, 2);
	const file = store(work.slot);
	const data = JSON.parse(readFileSync(file, "utf8"));
	data["openai-codex"].accountId = "other";
	writeFileSync(file, JSON.stringify(data));
	await assert.rejects(accounts.resolveDefault(repo), /identity/i);
	await accounts.logout(work.slot);
	await assert.rejects(accounts.resolveDefault(repo), /login/i);
});

test("reject redirected credential files and conflicting policy rows instead of picking a winner", async t => {
	const { accounts, dir, store, ambient, unrelated } = fixture(t);
	const { repo } = repository(dir);
	const work = await accounts.login(accounts.createSlot("Work"), interaction);
	await accounts.setDefault(null, work);
	const other = accounts.createSlot("Other");
	symlinkSync(ambient, store(other));
	await assert.rejects(accounts.login(other, interaction), /private/i);
	assert.equal(readFileSync(ambient, "utf8"), unrelated);
	// Simulate damaged policy without the uniqueness constraint.
	const db = new DatabaseSync(join(dir, "codex-accounts", "policy.sqlite"));
	db.exec(`ALTER TABLE defaults RENAME TO original;
		CREATE TABLE defaults AS SELECT * FROM original;
		INSERT INTO defaults VALUES ('', 2, NULL, NULL);`);
	db.close();
	await assert.rejects(accounts.resolveDefault(repo), /policy/i);
});

test("Pi refreshes once across processes; concurrent default writes each advance the revision", async t => {
	const { accounts, dir, state } = fixture(t);
	state.lifetime = 30;
	const work = await accounts.login(accounts.createSlot("Work"), interaction);
	// Hold the child's real Pi refresh lock until this process has started resolving the same slot.
	const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
		import { once } from "node:events";
		import { openCodexAccounts } from ${JSON.stringify(new URL("./codex-accounts.ts", import.meta.url).href)};
		const accounts = openCodexAccounts(process.argv[1]);
		globalThis.fetch = async (_, init) => {
			if (init.body.get("grant_type") !== "refresh_token") throw new Error();
			console.log("refresh");
			await once(process.stdin, "data");
			return (${oauth})("work", 3600, "rotated");
		};
		console.log(await accounts.setDefault(null, accounts.identity(process.argv[2])));
		accounts.close();
	`, dir, work.slot], { timeout: 15000, env: { HOME: dir, PATH: process.env.PATH, PI_OFFLINE: "1" } });
	t.after(() => child.kill());
	const done = once(child, "close");
	let output = "";
	child.stdout.on("data", chunk => { output += chunk; });
	await Promise.race([once(child.stdout, "data"), done]);
	assert.equal(output.trim(), "refresh");
	const pending = accounts.setDefault(null, work);
	child.stdin.end("go");
	const revision = await pending;
	assert.equal((await done)[0], 0);
	assert.deepEqual([revision, Number(output.split("\n")[1])].sort(), [1, 2]);
	await accounts.verify(work);
});

test("revoked refresh and replacement during refresh fail closed without leaking provider errors", async t => {
	const { accounts, state } = fixture(t);
	state.lifetime = 30;
	const work = await accounts.login(accounts.createSlot("Work"), interaction);
	state.refresh = () => new Response("synthetic-refresh", { status: 401 });
	await assert.rejects(accounts.verify(work), error => /authentication failed/i.test(error.message) && !error.cause && !error.message.includes("synthetic"));
	state.refresh = () => oauth("home");
	await assert.rejects(accounts.verify(work), /identity changed/i);
	await assert.rejects(accounts.verify(work), /identity changed/i);
});

test("policy changes and ambient logins during refresh invalidate a pending resolution", async t => {
	const { accounts, state, dir, ambient } = fixture(t);
	const { repo } = repository(dir);
	const work = await accounts.login(accounts.createSlot("Work"), interaction);
	await accounts.setDefault(null, work);
	state.lifetime = 30;
	await accounts.login(work.slot, interaction);
	state.refresh = async () => {
		await accounts.setDefault(repo, null);
		return oauth("work", 3600, "rotated");
	};
	await assert.rejects(accounts.resolveDefault(repo), /policy changed/i);
	assert.equal((await accounts.resolveDefault(repo)).repositoryRevision, 1);
	await accounts.login(work.slot, interaction);
	state.refresh = () => {
		writeFileSync(ambient, '{"openai-codex":{"type":"oauth"}}');
		return oauth("work", 3600, "rotated");
	};
	await assert.rejects(accounts.resolveDefault(repo), /ambient/i);
});
