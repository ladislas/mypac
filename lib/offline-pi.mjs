import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

// Import before extensions that resolve session paths at module load.
const root = mkdtempSync(join(tmpdir(), "offline-pi-"));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.PI_CODING_AGENT_DIR = root;
process.env.PI_OFFLINE = "1";
writeFileSync(join(root, "models.json"), JSON.stringify({
	providers: { synthetic: {
		api: "openai-responses", apiKey: "synthetic", baseUrl: "https://offline.invalid/v1", models: [{ id: "fixture" }],
	} },
}));
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");

const dir = join(root, "sessions");
mkdirSync(dir);

export async function openSession(manager, uiContext, mode, extensionFactories, additionalExtensionPaths = []) {
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { keepRecentTokens: 1 } });
	const resourceLoader = new DefaultResourceLoader({
		cwd: root, agentDir: root, settingsManager, extensionFactories, additionalExtensionPaths,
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

export function intercept(t) {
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

export { root, dir, SessionManager };
