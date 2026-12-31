import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { AuthInteraction } from "@earendil-works/pi-ai";
import { getAgentDir, ModelRuntime, readStoredCredential } from "@earendil-works/pi-coding-agent";
import { openCodexSession, type SessionOptions } from "./codex-session.ts";

const provider = "openai-codex";
export type Identity = Readonly<{ slot: string; accountId: string }>;

function repositoryId(cwd: string) {
	try {
		if (!isAbsolute(cwd)) throw new Error();
		const path = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
			cwd, encoding: "utf8", stdio: "pipe", env: { PATH: process.env.PATH, HOME: process.env.HOME },
		}).replace(/\n$/, "");
		if (!isAbsolute(path) || path.includes("\n")) throw new Error();
		return realpathSync(path);
	} catch {
		throw new Error("Cannot establish Codex repository identity");
	}
}

function checkPrivate(path: string, directory = false) {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat && !directory) return;
	if (!stat || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
		|| (stat.mode & 0o077) || stat.uid !== process.getuid?.()) {
		throw new Error("Expected private, user-owned Codex account storage");
	}
}

// Evaluations suppress extensions. Check the original checkout before isolating
// it, without creating policy or loading any named credential.
export function assertEvaluationAllowed(agentDir: string, cwd: string) {
	const root = join(agentDir, "codex-accounts");
	const path = join(root, "policy.sqlite");
	if (!lstatSync(root, { throwIfNoEntry: false })) return;
	checkPrivate(root, true);
	if (!lstatSync(path, { throwIfNoEntry: false })) return;
	checkPrivate(path);
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const rows = db.prepare("SELECT slot FROM defaults WHERE scope = ?").all(repositoryId(cwd));
		if (rows.length > 1 || rows.some(row => row.slot !== null)) throw new Error("Cannot evaluate a repository with a managed Codex binding");
	} finally {
		db.close();
	}
}

// Read only: opening Pi's writable storage would create a missing ambient auth.json.
function requireNoAmbient(path: string) {
	if (!lstatSync(path, { throwIfNoEntry: false })) return;
	try {
		const data = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
		if (data && typeof data === "object" && !Array.isArray(data) && !Object.hasOwn(data, provider)) return;
	} catch {
		// Parse errors can contain credential bytes.
	}
	throw new Error("Cannot rule out ambient Codex login; check Pi auth.json and use native /logout for openai-codex");
}

function storedCredential(path: string, resolved?: string) {
	checkPrivate(path);
	const credential = readStoredCredential(provider, path);
	if (credential?.type !== "oauth" || !credential.refresh || typeof credential.refresh !== "string"
		|| !Number.isFinite(credential.expires) || !credential.access) throw new Error("Codex login missing or invalid; sign in again");
	// Pi derives its actual SSE account header from the access token, not the stored label.
	try {
		const parts = credential.access.split(".");
		const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString());
		const id = payload["https://api.openai.com/auth"].chatgpt_account_id;
		if (parts.length === 3 && typeof id === "string" && /^[\w-]+$/.test(id) && id === credential.accountId
			&& (resolved === undefined || (credential.access === resolved && credential.expires > Date.now()))) {
			return { accountId: id, apiKey: credential.access, expires: credential.expires };
		}
	} catch {
		// Never propagate token parsing diagnostics.
	}
	throw new Error("Invalid Codex login identity; sign in again");
}

/** The trusted Pi agent directory owns both policy and native stores, never the project. */
export function openCodexAccounts(agentDir = getAgentDir()) {
	if (!isAbsolute(agentDir)) throw new Error("Expected an absolute Pi agent directory");
	const root = join(agentDir, "codex-accounts");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	checkPrivate(root, true);
	const ambient = join(agentDir, "auth.json");
	const policy = join(root, "policy.sqlite");
	checkPrivate(policy);
	closeSync(openSync(policy, "a", 0o600));
	function storeId() {
		checkPrivate(root, true);
		checkPrivate(policy);
		const { dev, ino } = lstatSync(policy, { bigint: true });
		return createHash("sha256").update(JSON.stringify([realpathSync(policy), String(dev), String(ino)])).digest("hex");
	}
	const opened = storeId();
	const db = new DatabaseSync(policy);
	db.exec(`PRAGMA busy_timeout = 5000;
		CREATE TABLE IF NOT EXISTS slots (slot TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT;
		CREATE TABLE IF NOT EXISTS defaults (
			scope TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK (revision > 0),
			slot TEXT REFERENCES slots, accountId TEXT, CHECK ((slot IS NULL) = (accountId IS NULL))
		) STRICT;`);

	function createSlot(name: string) {
		if (!name.trim() || name !== name.trim()) throw new Error("Invalid Codex account name");
		const slot = randomUUID();
		db.prepare("INSERT INTO slots VALUES (?, ?)").run(slot, name);
		return slot;
	}

	function store(slot: string) {
		if (!/^[a-f0-9-]{36}$/.test(slot) || !db.prepare("SELECT 1 FROM slots WHERE slot = ?").get(slot)) {
			throw new Error("Unknown Codex slot");
		}
		checkPrivate(root, true);
		const path = join(root, `${slot}.json`);
		checkPrivate(path);
		return path;
	}

	async function native<T>(path: string, operation: (runtime: ModelRuntime) => Promise<T>) {
		try {
			const runtime = await ModelRuntime.create({ authPath: path, modelsPath: null, refreshOnCreate: false });
			try {
				return await operation(runtime);
			} finally {
				await runtime.dispose();
			}
		} catch {
			// Pi login/synchronization errors may carry credentials or the token endpoint response.
			throw new Error("Native Codex authentication failed; check the slot and sign in again");
		}
	}

	async function login(slot: string, interaction: AuthInteraction): Promise<Identity> {
		const path = store(slot);
		const id = await native(path, async runtime => {
			const credential = await runtime.login(provider, "oauth", interaction);
			if (credential.type !== "oauth") throw new Error();
			return credential.accountId;
		});
		const { accountId } = storedCredential(path);
		if (id !== accountId) throw new Error("Codex identity changed during login");
		return { slot, accountId };
	}

	async function verify({ slot, accountId }: Identity) {
		const path = store(slot);
		requireNoAmbient(ambient);
		if (storedCredential(path).accountId !== accountId) throw new Error("Codex identity changed");
		const result = await native(path, runtime => runtime.getAuth(provider));
		requireNoAmbient(ambient);
		if (!result?.auth.apiKey || storedCredential(path, result.auth.apiKey).accountId !== accountId) throw new Error("Codex identity changed");
	}

	// The empty scope is global. Retain null bindings so unbind/rebind cannot reuse an old revision.
	async function setDefault(cwd: string | null, identity: Identity | null) {
		const scope = cwd === null ? "" : repositoryId(cwd);
		const binding = identity === null ? null : { slot: identity.slot, accountId: identity.accountId };
		if (binding) await verify(binding);
		if (cwd !== null && repositoryId(cwd) !== scope) throw new Error("Codex repository changed");
		const row = db.prepare(`INSERT INTO defaults VALUES (?, 1, ?, ?)
			ON CONFLICT(scope) DO UPDATE SET revision = revision + 1, slot = excluded.slot, accountId = excluded.accountId
			RETURNING revision`).get(scope, binding?.slot ?? null, binding?.accountId ?? null);
		return Number(row!.revision);
	}

	function policyFor(cwd: string) {
		const repository = repositoryId(cwd);
		const rows = db.prepare("SELECT scope, revision, slot, accountId FROM defaults WHERE scope IN (?, '')").all(repository);
		const bindings = new Map<string, { revision: number; identity: Identity | null }>();
		for (const { scope, revision, slot, accountId } of rows) {
			if (typeof scope !== "string" || bindings.has(scope) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
				throw new Error("Invalid or ambiguous Codex policy");
			}
			if (slot === null && accountId === null) bindings.set(scope, { revision, identity: null });
			else if (typeof slot === "string" && typeof accountId === "string") bindings.set(scope, { revision, identity: { slot, accountId } });
			else throw new Error("Invalid Codex policy identity");
		}
		const local = bindings.get(repository);
		const chosen = local?.identity ? local : bindings.get("");
		return {
			identity: chosen?.identity ?? null, repository, repositoryRevision: local?.revision ?? 0, revision: chosen?.revision ?? 0,
			source: local?.identity ? "repository" as const : "global" as const,
		};
	}

	function selection(cwd: string) {
		const { identity, ...policy } = policyFor(cwd);
		if (!identity) throw new Error("Select a Codex account explicitly");
		return { ...identity, ...policy };
	}

	async function resolveDefault(cwd: string) {
		const selected = selection(cwd);
		await verify(selected);
		if (!isDeepStrictEqual(selected, selection(cwd))) throw new Error("Codex policy changed during resolution");
		return selected;
	}

	const identity = (slot: string): Identity => ({ slot, accountId: storedCredential(store(slot)).accountId });
	const slots = () => db.prepare("SELECT slot, name FROM slots ORDER BY rowid").all().map(row => ({ slot: String(row.slot), name: String(row.name) }));
	function openSession(options: SessionOptions) {
		return openCodexSession(options, {
			root, db, policyFor, verify, identity, slots,
			resolve(slot) {
				requireNoAmbient(ambient);
				const credential = storedCredential(store(slot));
				if (credential.expires <= Date.now()) throw new Error("Codex login expired; revalidate the session");
				return credential;
			},
		});
	}

	return {
		policyStore() {
			if (storeId() !== opened) throw new Error("Managed Codex policy store changed; reopen Pi");
			return opened;
		},
		createSlot, login, verify, setDefault, resolveDefault, identity, slots, openSession, policyFor,
		logout: (slot: string) => native(store(slot), runtime => runtime.logout(provider)),
		close: () => db.close(),
	};
}
