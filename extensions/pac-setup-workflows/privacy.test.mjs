import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dir, intercept, openSession, root, SessionManager } from "../../lib/offline-pi.mjs";
import { REQUIRED_PAC_LABELS } from "./config.ts";
import setup from "./index.ts";

const context = join(import.meta.dirname, "../context/index.ts");
const command = "/pac-setup-workflows";
const reports = /Pi base \+ other system instructions:|# \/pac-setup-workflows|# Pac workflow label|REMOTE-description|GH-diagnostic|Could not inspect GitHub labels/;

function fixture() {
	const events = [];
	const ui = {
		notify: message => events.push(message),
		confirm: async () => { events.push("confirm"); return true; },
	};
	const labels = REQUIRED_PAC_LABELS.map(label => ({ ...label }));
	labels[0].description = "\x1b[31mREMOTE-description\x1b[0m";
	labels.push({ name: "needs triage", color: "abcdef", description: "conflicting" });
	labels.splice(1, 1);
	const exec = async (bin, args) => {
		assert.equal(bin, "gh");
		events.push(args[0]);
		if (args[0] === "api") return { code: 0, stdout: JSON.stringify([labels]) };
		if (args[1] === "create") return { code: 0, stdout: "" };
		return { code: 1, stderr: "\x1b[31mGH-diagnostic stderr\x1b[0m", stdout: "GH-diagnostic stdout" };
	};
	const open = (manager, mode) => openSession(manager, ["rpc", "tui"].includes(mode) ? ui : undefined, mode,
		[pi => setup({ ...pi, exec })], [context]);
	return { events, ui, open };
}

for (const mode of ["tui", "rpc"]) {
	test(`${mode}: declining the displayed plan never writes labels`, async t => {
		const requests = intercept(t);
		const { events, ui, open } = fixture();
		ui.confirm = async () => {
			assert.match(events.at(-1), /apply plan.*REMOTE-description/s);
			events.push("declined");
			return false;
		};
		const session = await open(SessionManager.inMemory(root), mode);
		t.after(() => session.dispose());
		await session.prompt(`${command} labels apply --repo fake/fixture`);
		assert.ok(events.includes("declined"));
		assert.ok(!events.includes("label"));
		assert.match(events.at(-1), /apply cancelled/);
		// In Pi's TUI, the last info notification replaces the previous one.
		if (mode === "tui") assert.match(events.at(-1), /apply plan.*Conflicts not auto-resolved/s);
		assert.equal(requests.length, 0);
	});
}

for (const mode of ["rpc", "json", "print"]) {
	test(`${mode}: context and setup stay local through the next request and fresh resume`, async t => {
		const requests = intercept(t);
		const { events, open } = fixture();
		const manager = SessionManager.create(root, dir);
		const session = await open(manager, mode);
		const stderr = t.mock.method(process.stderr, "write", text => { events.push(text); return true; });
		const stdout = t.mock.method(process.stdout, "write", () => true);
		const before = manager.getEntries();
		await session.prompt("/context");
		await session.prompt(`${command} help`);
		await session.prompt(`${command} labels check`);
		await session.prompt(`${command} labels apply --repo fake/fixture`);
		const after = manager.getEntries();
		assert.equal(requests.length, 0);
		stdout.mock.restore();
		stderr.mock.restore();
		await session.prompt("genuine-user-control");
		const file = manager.getSessionFile();
		session.dispose();
		const resumed = await open(SessionManager.open(file, dir), mode);
		await resumed.prompt("resume-user-control");
		resumed.dispose();
		assert.equal(requests.length, 2);
		assert.match(requests[1], /resume-user-control/);
		for (const body of requests) assert.match(body, /genuine-user-control/);
		const saved = readFileSync(file, "utf8");
		assert.match(saved, /genuine-user-control/);
		assert.deepEqual([saved, ...requests].map(body => body.match(new RegExp(reports, "g")) ?? []), [[], [], []]);
		assert.deepEqual(after, before);
		assert.equal(stdout.mock.callCount(), 0);
		const local = events.join("\n");
		assert.match(local, /Context\n\nWindow:/);
		assert.match(local, /# \/pac-setup-workflows/);
		assert.match(local, /GH-diagnostic stderr\nGH-diagnostic stdout/);
		assert.match(local, /REMOTE-description/);
		assert.doesNotMatch(local, /\x1b/);
		assert.match(local, /apply plan/);
		assert.match(local, /Conflicts not auto-resolved\n- /);
		if (mode === "rpc") {
			assert.equal(stderr.mock.callCount(), 0);
			assert.deepEqual(events.filter(e => ["api", "confirm", "label"].includes(e)), ["api", "confirm", "label", "label", "api"]);
			assert.match(local, /apply results.*✓.*✗.*GH-diagnostic/s);
		} else {
			assert.match(local, /requires explicit interactive confirmation/);
			assert.ok(!events.includes("label"));
		}
	});
}
