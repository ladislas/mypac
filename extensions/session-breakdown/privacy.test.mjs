import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildWorkflowSessionName } from "../session-names/helpers.ts";

// Resolve the extension's session root only after isolating this test process.
const root = mkdtempSync(join(tmpdir(), "breakdown-"));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.PI_CODING_AGENT_DIR = root;
process.env.PI_OFFLINE = "1";
writeFileSync(join(root, "models.json"), JSON.stringify({
	providers: { synthetic: {
		api: "openai-responses", apiKey: "synthetic", baseUrl: "https://offline.invalid/v1", models: [{ id: "fixture" }],
	} },
}));
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");

const { default: breakdown } = await import("./index.ts");
const dir = join(root, "sessions");
mkdirSync(dir);

async function open(manager, uiContext, mode = "tui") {
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { keepRecentTokens: 1 } });
	const resourceLoader = new DefaultResourceLoader({
		cwd: root, agentDir: root, settingsManager, extensionFactories: [breakdown],
		noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true,
	});
	await resourceLoader.reload();
	const modelRuntime = await ModelRuntime.create();
	const { session } = await createAgentSession({
		cwd: root, agentDir: root, sessionManager: manager, settingsManager, resourceLoader, tools: [],
		modelRuntime, model: modelRuntime.getModel("synthetic", "fixture"),
	});
	await session.bindExtensions({ mode, uiContext });
	return session;
}

function intercept(t) {
	const requests = [];
	t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.equal(new URL(url).hostname, "offline.invalid");
		requests.push(init.body);
		const events = [
			{ type: "response.output_item.added", item: { type: "message", content: [] } },
			{ type: "response.output_item.done", item: { type: "message", content: [{ type: "output_text", text: "synthetic reply" }] } },
			{ type: "response.completed", response: { status: "completed", output: [] } },
		];
		return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
	});
	return requests;
}

test("compact and lifetime stay local across the next request and fresh resume", async t => {
	const requests = intercept(t);
	const manager = SessionManager.create(root, dir);
	const notifications = [];
	const ui = { notify: text => notifications.push(text) };
	const session = await open(manager, ui);
	const name = buildWorkflowSessionName("lwot", "SECRETautomatic");
	assert.match(name, /SECRETautomatic/);
	for (const [i, title] of [name, "SECRETmanual", undefined].entries()) {
		const timestamp = new Date().toISOString();
		const records = [
			{ type: "session", timestamp, cwd: "/project", id: `abc0000${i}` },
			{ type: "session_info", name: title },
			{ type: "message", message: { role: "user", content: "SECRETprompt" } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "SECRETreply" }], model: "test-model", usage: { totalTokens: 200, cost: { total: 4 } } } },
			{ type: "message", message: { role: "toolResult", content: "SECRETtool" } },
		];
		writeFileSync(join(dir, `${timestamp.replace(/[:.]/g, "-")}_${i}.jsonl`), records.map(r => JSON.stringify(r)).join("\n"));
	}
	const before = manager.getEntries();
	await session.prompt("/session-breakdown --no-color");
	await session.prompt("/session-breakdown lifetime --no-color");
	assert.equal(requests.length, 0);
	assert.deepEqual(manager.getEntries(), before);
	await session.prompt("ordinary-control");
	const file = manager.getSessionFile();
	session.dispose();
	const resumed = await open(SessionManager.open(file, dir), ui);
	await resumed.prompt("resume-control");
	resumed.dispose();
	assert.equal(requests.length, 2);
	assert.match(requests[1], /resume-control/);
	for (const body of requests) {
		assert.match(body, /ordinary-control/);
		assert.doesNotMatch(body, /Pi session breakdown|SECRET/);
	}
	assert.doesNotMatch(readFileSync(file, "utf8"), /session-breakdown|Pi session breakdown|SECRET/);
	const reports = notifications.filter(text => text.includes("Pi session breakdown"));
	assert.equal(reports.length, 2);
	for (const text of reports) {
		assert.match(text, /\$12\.00/);
		assert.match(text, /test-model/);
		for (const id of ["abc00000", "abc00001", "abc00002"]) assert.ok(text.includes(id));
		assert.doesNotMatch(text, /SECRET|\x1b/);
	}
});

async function resumeLegacy(t, ui) {
	const manager = SessionManager.create(root, dir);
	const target = manager.appendMessage({ role: "user", timestamp: Date.now(), content: "prior-control" });
	manager.appendCustomMessageEntry("session-breakdown", "SECRETlegacy", true);
	manager.appendCustomMessageEntry("other", "Pi session breakdown custom-control", true);
	manager.appendMessage({ role: "assistant", timestamp: Date.now(), content: [{ type: "text", text: "prior reply" }], usage: { totalTokens: 1 } });
	const file = manager.getSessionFile();
	const session = await open(SessionManager.open(file, dir), ui);
	t.after(() => session.dispose());
	await session.prompt("ordinary-control");
	return { file, session, target };
}

test("replaying a pre-fix session omits only the legacy report", async t => {
	const requests = intercept(t);
	const warnings = [];
	const { session, target, file } = await resumeLegacy(t, { notify: text => warnings.push(text) });
	await assert.rejects(session.compact(), /Compaction cancelled/);
	assert.equal((await session.navigateTree(target, { summarize: true })).cancelled, true);
	assert.equal((await session.navigateTree(target, { summarize: false })).cancelled, false);
	assert.equal(warnings.length, 2);
	for (const warning of warnings) assert.match(warning, /Summary cancelled:.*old session breakdown/);
	assert.equal(requests.length, 1);
	assert.match(requests[0], /Pi session breakdown custom-control/);
	assert.match(requests[0], /ordinary-control/);
	assert.doesNotMatch(requests[0], /SECRETlegacy/);
	assert.match(readFileSync(file, "utf8"), /SECRETlegacy/);
});

for (const operation of ["compaction", "branch summary"]) {
	test(`legacy report blocks ${operation} even when notification throws`, async t => {
		const requests = intercept(t);
		const notify = t.mock.fn(() => { throw new Error("notification unavailable"); });
		const { session, target } = await resumeLegacy(t, { notify });
		assert.equal(requests.length, 1);
		if (operation === "compaction") {
			await assert.rejects(session.compact(), /Compaction cancelled/);
		} else {
			assert.equal((await session.navigateTree(target, { summarize: true })).cancelled, true);
		}
		assert.equal(notify.mock.callCount(), 1);
		assert.equal(requests.length, 1);
	});
}

for (const mode of ["print", "json"]) {
	test(`${mode} mode writes both local reports to stderr without a turn`, async t => {
		const requests = intercept(t);
		const session = await open(SessionManager.inMemory(root), undefined, mode);
		const output = [];
		t.mock.method(process.stderr, "write", text => { output.push(text); return true; });
		await session.prompt("/session-breakdown --no-color");
		await session.prompt("/session-breakdown lifetime --no-color");
		session.dispose();
		assert.equal(requests.length, 0);
		assert.match(output[0], /^Pi session breakdown\n/);
		assert.match(output[1], /^Pi session breakdown · Lifetime/);
		assert.doesNotMatch(output.join(""), /SECRET|\x1b/);
	});
}
