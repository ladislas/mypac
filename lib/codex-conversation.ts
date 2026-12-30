import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { parseSessionEntries, SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Identity } from "./codex-accounts.ts";

export type Transition = Identity & {
	repository: string;
	repositoryRevision: number;
	revision: number;
	source: "repository" | "global" | "override";
};

type Journal = { history: Transition[]; markers: string[]; pending?: boolean };
const marker = "mypac.codex-selection";

export class ConversationInUse extends Error {
	readonly fork: () => SessionManager;

	constructor(fork: () => SessionManager) {
		super("Conversation already has a writer. Fork explicitly to continue in a separate session.");
		this.fork = fork;
	}
}

// A transaction in a separate empty database gives each conversation its own
// process-safe lock. SQLite releases it on crash; no PID or timeout takeover.
function claim(root: string, manager: SessionManager) {
	const file = manager.getSessionFile();
	if (!file) return;
	const key = createHash("sha256").update(manager.getSessionId()).digest("hex");
	const lock = new DatabaseSync(join(root, `${key}.lock`));
	try {
		lock.exec("BEGIN IMMEDIATE");
		return lock;
	} catch (error) {
		lock.close();
		if ((error as { errcode?: number }).errcode !== 5) throw error;
		const cwd = manager.getCwd();
		const dir = manager.getSessionDir();
		throw new ConversationInUse(() => SessionManager.forkFrom(file, cwd, dir));
	}
}

function savedEntries(file: string, id: string, parent: string | null) {
	const content = readFileSync(file, "utf8");
	const [header, ...entries] = parseSessionEntries(content);
	// Pi tolerates malformed lines. Skipping one could hide a transition.
	requireLineage(header?.type === "session" && header.id === id && (header.parentSession ?? null) === parent
		&& entries.length + 1 === content.split("\n").filter(line => line.trim()).length);
	const seen = new Set<string>();
	for (const entry of entries) {
		requireLineage(entry.type !== "session" && !seen.has(entry.id) && (entry.parentId === null || seen.has(entry.parentId)));
		seen.add(entry.id);
	}
	return entries as SessionEntry[];
}

function markers(entries: SessionEntry[]) {
	const result: string[] = [];
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== marker) continue;
		requireLineage(typeof entry.data === "string");
		result.push(entry.data);
	}
	return result;
}

function readJournal(value: unknown): Journal {
	const journal: Journal = JSON.parse(String(value));
	const { history, markers } = journal;
	requireLineage(Array.isArray(markers) && markers.length && Array.isArray(history) && history.length);
	for (const step of history) {
		requireLineage(step.repository === history[0].repository && typeof step.repository === "string"
			&& Number.isSafeInteger(step.repositoryRevision) && Number.isSafeInteger(step.revision)
			&& typeof step.slot === "string" && typeof step.accountId === "string"
			&& ["repository", "global", "override"].includes(step.source));
	}
	return journal;
}

// No journal, parent or managed markers. Ordinary unbound providers may
// continue this transcript, but never silently assign it to a Codex account.
export class UnmanagedTranscript extends Error {}

function requireLineage(valid: unknown): asserts valid {
	if (!valid) throw new Error("Unknown or conflicting Codex session lineage; reopen the original or start a new session");
}

/** Pi only flushes a new transcript on its first user/assistant message. Keep
 * the durable timeline in trusted user storage, with opaque, non-prompt anchors
 * in Pi. A branch's active path is not the conversation's selection history. */
export function openConversation(root: string, db: DatabaseSync, manager: SessionManager) {
	const id = manager.getSessionId();
	const file = manager.getSessionFile();
	const parent = manager.getHeader()?.parentSession;
	const lock = claim(root, manager);
	let journal: Journal = { history: [], markers: [] };
	let closed = false;
	let transcript: Stats | undefined;

	function validateTranscript(entries: SessionEntry[]) {
		if (!file) return;
		const stat = statSync(file, { throwIfNoEntry: false });
		if (!stat) {
			// Pi 1.12's public isPersisted() means file-backed, not flushed.
			// Only an explicitly unflushed manager may lack a transcript.
			transcript = undefined; // Revalidate even if a recreated file reuses the inode.
			requireLineage(manager["flushed"] === false);
			return;
		}
		// Pi can recreate a deleted file on append without its header or history.
		// Check the full transcript on acquisition, first flush or replacement.
		if (!transcript || stat.dev !== transcript.dev || stat.ino !== transcript.ino || stat.birthtimeMs !== transcript.birthtimeMs) {
			// Pi keeps optional undefined fields in memory that JSONL omits.
			requireLineage(isDeepStrictEqual(savedEntries(file, id, parent ?? null), JSON.parse(JSON.stringify(entries))));
			transcript = stat;
		}
	}

	function validate() {
		const entries = manager.getEntries();
		requireLineage(!closed && manager.getSessionId() === id && manager.getSessionFile() === file
			&& manager.getHeader()?.parentSession === parent && isDeepStrictEqual(markers(entries), journal.markers));
		validateTranscript(entries);
		if (!journal.history.length && !entries.every(e => ["model_change", "thinking_level_change", "session_info", "custom"].includes(e.type))) {
			throw new UnmanagedTranscript("Unknown Codex session lineage; start a new session for managed Codex");
		}
	}

	try {
		db.exec(`CREATE TABLE IF NOT EXISTS codex_sessions (
			id TEXT PRIMARY KEY, file TEXT UNIQUE NOT NULL, parent TEXT, journal TEXT NOT NULL
		) STRICT`);
		const row = file && db.prepare("SELECT * FROM codex_sessions WHERE id = ? OR file = ?").get(id, file);
		if (row) {
			requireLineage(row.id === id && row.file === file && row.parent === (parent ?? null));
			journal = readJournal(row.journal);
		} else if (parent) {
			const entries: SessionEntry[] = JSON.parse(JSON.stringify(manager.getEntries()));
			const origin = db.prepare("SELECT * FROM codex_sessions WHERE file = ?").get(parent);
			requireLineage(origin && typeof origin.id === "string" && (origin.parent === null || typeof origin.parent === "string"));
			const source = savedEntries(parent, origin.id, origin.parent);
			const prior = readJournal(origin.journal);
			requireLineage(isDeepStrictEqual(markers(source), prior.markers));
			// Pi forks may re-chain labels and keep only the current branch. Don't
			// import unrelated entries merely because the header names a known file.
			const byId = new Map(source.map(entry => [entry.id, entry]));
			for (const entry of entries) {
				if (entry.type === "label") continue;
				const original = byId.get(entry.id);
				requireLineage(original && isDeepStrictEqual({ ...original, parentId: entry.parentId }, entry));
			}
			journal = { history: prior.history, markers: markers(entries) };
			// Pin inheritance even if the user cancels. Later changes in the
			// original window must never retarget this fork on resume.
			// If the parent advanced or the fork omitted its last anchor, the
			// parent's current choice cannot implicitly authorize this branch.
			save(prior.history, prior.pending || journal.markers.at(-1) !== prior.markers.at(-1));
		}
		validate();
	} catch (error) {
		lock?.close();
		throw error;
	}

	function save(history: Transition[], pending = false) {
		validate();
		const anchor = randomUUID();
		const next = { history, markers: [...journal.markers, anchor], pending };
		// A partial write leaves mismatched anchors and cannot authorize a reload.
		if (file) db.exec("BEGIN IMMEDIATE");
		try {
			if (file) db.prepare(`INSERT INTO codex_sessions VALUES (?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET journal=excluded.journal`).run(id, file, parent ?? null, JSON.stringify(next));
			manager.appendCustomEntry(marker, anchor);
			if (file) db.exec("COMMIT");
			journal = next;
		} catch (error) {
			if (file && db.isTransaction) db.exec("ROLLBACK");
			throw error;
		}
	}

	return {
		validate,
		save: (next: Transition) => save([...journal.history, next]),
		get current() { return journal.history.at(-1); },
		get pending() { return journal.pending; },
		history: () => structuredClone(journal.history),
		close() { closed = true; lock?.close(); },
	};
}
