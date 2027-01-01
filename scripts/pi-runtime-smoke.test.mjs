import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function createFixture(t) {
	const root = mkdtempSync(join(tmpdir(), "mypac-pi-smoke-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const agentDir = join(root, "agent");
	const projectDir = join(root, "project");
	mkdirSync(agentDir);
	mkdirSync(projectDir);
	return { root, agentDir, projectDir };
}

function runPiRuntimeSmoke(agentDir, cwd) {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !/(?:API_KEY|AUTH_TOKEN|OAUTH_TOKEN)$/.test(key)),
	);
	return spawnSync("pi", ["--offline", "--no-approve", "--no-session", "--print"], {
		cwd,
		env: { ...env, PI_CODING_AGENT_DIR: agentDir },
		input: "",
		encoding: "utf8",
	});
}

test("Pi runtime smoke accepts the registered current mypac package without auth", (t) => {
	const { agentDir, projectDir } = createFixture(t);
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ packages: [join(import.meta.dirname, "..")] }),
	);

	const result = runPiRuntimeSmoke(agentDir, projectDir);

	assert.equal(result.status, 0, result.stderr);
});

test("Pi runtime smoke fails for a broken registered extension", (t) => {
	const { root, agentDir, projectDir } = createFixture(t);
	const packageDir = join(root, "broken-package");
	mkdirSync(packageDir);
	writeFileSync(
		join(packageDir, "package.json"),
		JSON.stringify({
			name: "broken-pi-runtime-smoke",
			version: "1.0.0",
			pi: { extensions: ["./broken.ts"] },
		}),
	);
	writeFileSync(join(packageDir, "broken.ts"), "throw new Error('deliberate runtime smoke failure');\n");
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [packageDir] }));

	const result = runPiRuntimeSmoke(agentDir, projectDir);

	assert.equal(result.status, 1);
	assert.match(result.stderr, /Failed to load extension/);
	assert.match(result.stderr, /deliberate runtime smoke failure/);
});
