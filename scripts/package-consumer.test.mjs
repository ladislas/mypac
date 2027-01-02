import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const sourcePackageJson = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
const hostDependencies = sourcePackageJson.peerDependencies;
const expectedExtensions = [
	"codex", "context", "footer", "headroom", "notify",
	"pac-setup-workflows", "pac-worktree", "personas", "session-breakdown", "session-names", "shared-append-system",
	"slidedeck", "undo", "uv", "whimsical",
];
const expectedSkills = [
	"pac-caveman", "pac-changelog", "pac-commit", "pac-deep-read", "pac-diagnose", "pac-explore", "pac-github",
	"pac-github-issue-create", "pac-grill-me", "pac-grill-with-docs", "pac-handoff", "pac-improve-architecture",
	"pac-librarian", "pac-pi-extension", "pac-review",
	"pac-review-standards-spec", "pac-session-review", "pac-slidedeck", "pac-tdd", "pac-to-issues", "pac-to-prd", "pac-triage",
	"pac-upstream-checkpoints", "pac-uv", "pac-write-pi-prompts", "pac-writing-for-agents", "pac-zoom-out",
];
const expectedPrompts = [
	"pac-caveman", "pac-deep-read", "pac-diagnose", "pac-explore", "pac-fix-copilot-review", "pac-grill-me",
	"pac-grill-with-docs", "pac-handoff", "pac-hello-world", "pac-improve-architecture",
	"pac-llat", "pac-lwot", "pac-session-review", "pac-to-issues", "pac-to-prd", "pac-triage", "pac-upstream-checkpoints",
	"pac-zoom-out",
];
const expectedThemes = ["gruvbox-dark", "nightowl", "nord"];

let fixtureRoot;
let consumerDir;
let installedPackageDir;
let pi;

async function createLoader(packageDir, { projectTrusted = true, projectPackage = false } = {}) {
	const root = await mkdtemp(path.join(fixtureRoot, "loader-"));
	const cwd = path.join(root, "project");
	const agentDir = path.join(root, "agent");
	await mkdir(path.join(cwd, ".pi"), { recursive: true });
	await mkdir(agentDir, { recursive: true });
	await writeFile(
		projectPackage ? path.join(cwd, ".pi", "settings.json") : path.join(agentDir, "settings.json"),
		JSON.stringify({ packages: [packageDir] }),
	);

	const settingsManager = pi.SettingsManager.create(cwd, agentDir, { projectTrusted });
	const loader = new pi.DefaultResourceLoader({ cwd, agentDir, settingsManager, noContextFiles: true });
	await loader.reload();
	return loader;
}

async function copyInstalledPackage(name) {
	const destination = path.join(fixtureRoot, name);
	await cp(installedPackageDir, destination, { recursive: true });
	return destination;
}

function extensionNames(loader) {
	return loader.getExtensions().extensions.map((extension) => path.basename(path.dirname(extension.path))).sort();
}

before(async () => {
	fixtureRoot = await mkdtemp(path.join(tmpdir(), "mypac-consumer-"));
	const packDir = path.join(fixtureRoot, "pack");
	consumerDir = path.join(fixtureRoot, "consumer");
	await mkdir(packDir);
	await mkdir(consumerDir);

	const { stdout } = await execFileAsync("npm", ["pack", "--silent", "--json", "--pack-destination", packDir], {
		cwd: repoRoot,
	});
	const [{ filename }] = JSON.parse(stdout);
	const packageJson = {
		name: "mypac-consumer-fixture",
		version: "1.0.0",
		private: true,
		dependencies: {
			mypac: `file:${path.join(packDir, filename)}`,
			...hostDependencies,
		},
	};
	await writeFile(path.join(consumerDir, "package.json"), JSON.stringify(packageJson, null, 2));
	await execFileAsync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: consumerDir });
	await execFileAsync("npm", ["ls", "--all", "--json"], { cwd: consumerDir, maxBuffer: 10 * 1024 * 1024 });

	// Copies stay outside node_modules for native TS imports, but retain access to
	// the consumer's installed dependencies through their ancestor lookup path.
	await symlink(path.join(consumerDir, "node_modules"), path.join(fixtureRoot, "node_modules"), "dir");
	installedPackageDir = path.join(consumerDir, "node_modules", "mypac");
	pi = await import(pathToFileURL(path.join(consumerDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "index.js")));
});

after(async () => {
	await rm(fixtureRoot, { recursive: true, force: true });
});

test("clean consumer install discovers every packaged Pi resource", async () => {
	const loader = await createLoader(installedPackageDir);
	assert.deepEqual(loader.getExtensions().errors, []);
	assert.deepEqual(extensionNames(loader), expectedExtensions);
	assert.deepEqual(loader.getSkills().skills.map((skill) => skill.name).sort(), expectedSkills);
	assert.deepEqual(loader.getPrompts().prompts.map((prompt) => prompt.name).sort(), expectedPrompts);
	assert.deepEqual(loader.getThemes().themes.map((theme) => theme.name).sort(), expectedThemes);
	assert.deepEqual(loader.getSkills().diagnostics, []);
	assert.deepEqual(loader.getPrompts().diagnostics, []);
	assert.deepEqual(loader.getThemes().diagnostics, []);
});

test("installed authoring skills load with bundled references", async () => {
	const loader = await createLoader(installedPackageDir);
	const skills = loader.getSkills().skills;
	const general = skills.find((skill) => skill.name === "pac-writing-for-agents");
	const piWriting = skills.find((skill) => skill.name === "pac-write-pi-prompts");
	assert.ok(general && piWriting);
	for (const file of ["SKILL-MECHANICS.md", "UPSTREAM_LICENSE.md"]) {
		const content = await readFile(path.join(path.dirname(general.filePath), file), "utf8");
		assert.ok(content.trim().length > 0, `${file} must ship with the general authoring skill`);
	}
	const promptMechanics = await readFile(piWriting.filePath, "utf8");
	assert.match(promptMechanics, /\.\.\/pac-writing-for-agents\/SKILL\.md/);
});

test("installed uv hook loads its parser and quotes the shim directory", async () => {
	const packageDir = await copyInstalledPackage("uv's $HOME");
	const loader = await createLoader(packageDir);
	const extension = loader.getExtensions().extensions.find((entry) => path.basename(path.dirname(entry.path)) === "uv");
	const [check] = extension.handlers.get("tool_call");
	const input = { command: "command -v pip\ncat <<'ONE' <<'TWO'\npython -m pip\nONE\npip install example\nTWO" };
	await check({ type: "tool_call", toolName: "bash", input });
	const result = await pi.createBashTool(consumerDir).execute("consumer-data", input);
	const shim = path.join(path.dirname(extension.path), "intercepted-commands", "pip");
	assert.equal(result.content[0].text, `${await realpath(shim)}\npip install example\n`);
	const blocked = await check({ type: "tool_call", toolName: "bash", input: { command: ".venv/bin/python -m pip" } });
	assert.equal(blocked.block, true);
	assert.match(blocked.reason, /python -m pip.*is disabled/);
});

test("consumer resources reload from the installed package", async () => {
	const packageDir = await copyInstalledPackage("reload-package");
	const loader = await createLoader(packageDir);
	assert.equal(loader.getPrompts().prompts.some((prompt) => prompt.name === "consumer-reload"), false);

	await writeFile(path.join(packageDir, "prompts", "consumer-reload.md"), "Reloaded package prompt.\n");
	await loader.reload();
	assert.equal(loader.getPrompts().prompts.some((prompt) => prompt.name === "consumer-reload"), true);
});

test("malformed package resources are actionable without hiding unrelated resources", async () => {
	const packageDir = await copyInstalledPackage("malformed-package");
	await mkdir(path.join(packageDir, "extensions", "malformed"));
	await writeFile(path.join(packageDir, "extensions", "malformed", "index.ts"), "throw new Error('consumer fixture extension failure');\n");
	await writeFile(path.join(packageDir, "themes", "malformed.json"), "{ not-json\n");

	const loader = await createLoader(packageDir);
	assert.deepEqual(extensionNames(loader), expectedExtensions);
	assert.equal(loader.getExtensions().errors.length, 1);
	assert.match(loader.getExtensions().errors[0].path, /extensions[/\\]malformed[/\\]index\.ts$/);
	assert.match(loader.getExtensions().errors[0].error, /consumer fixture extension failure/);
	assert.deepEqual(loader.getSkills().skills.map((skill) => skill.name).sort(), expectedSkills);
	assert.deepEqual(loader.getPrompts().prompts.map((prompt) => prompt.name).sort(), expectedPrompts);
	assert.deepEqual(loader.getThemes().themes.map((theme) => theme.name).sort(), expectedThemes);
	assert.equal(loader.getThemes().diagnostics.length, 1);
	assert.match(loader.getThemes().diagnostics[0].path, /themes[/\\]malformed\.json$/);
});

test("project package resources load only after project trust", async () => {
	const untrusted = await createLoader(installedPackageDir, { projectTrusted: false, projectPackage: true });
	assert.deepEqual(extensionNames(untrusted), []);
	assert.deepEqual(untrusted.getSkills().skills, []);
	assert.deepEqual(untrusted.getPrompts().prompts, []);
	assert.deepEqual(untrusted.getThemes().themes, []);

	const trusted = await createLoader(installedPackageDir, { projectTrusted: true, projectPackage: true });
	assert.deepEqual(extensionNames(trusted), expectedExtensions);
	assert.deepEqual(trusted.getSkills().skills.map((skill) => skill.name).sort(), expectedSkills);
});

test("installed prompts use Pi defaults and explicit argument expansion", async () => {
	const packageDir = await copyInstalledPackage("prompt-package");
	await writeFile(path.join(packageDir, "prompts", "consumer-default.md"), "Value: ${1:-fallback}\n");
	const loader = await createLoader(packageDir);
	const { expandPromptTemplate } = await import(pathToFileURL(path.join(consumerDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core", "prompt-templates.js")));
	const prompts = loader.getPrompts().prompts;

	assert.equal(expandPromptTemplate("/consumer-default", prompts), "Value: fallback\n");
	assert.equal(expandPromptTemplate("/consumer-default explicit", prompts), "Value: explicit\n");
	assert.match(expandPromptTemplate("/pac-lwot issue 329", prompts), /\*\*Provided arguments\*\*: issue 329$/);
	const issueOnly = expandPromptTemplate("/pac-lwot https://github.com/ladislas/mypac/issues/501", prompts);
	assert.match(issueOnly, /\*\*Provided arguments\*\*: https:\/\/github\.com\/ladislas\/mypac\/issues\/501$/);
	const audit = "\nhttps://github.com/ladislas/mypac/issues/579\nAudit the release and report findings here.\n";
	assert.ok(expandPromptTemplate(`/pac-llat "${audit}"`, prompts).endsWith(`**Provided arguments**: ${audit}`));
	assert.match(expandPromptTemplate("/pac-deep-read long strategy memo", prompts), /\*\*Provided arguments\*\*: long strategy memo$/);
	assert.equal(expandPromptTemplate("/pac-lwot issue 329", []), "/pac-lwot issue 329");

	// Structural: follow named references through Pi's visible index, not cwd.
	const cwd = await mkdtemp(path.join(fixtureRoot, "prompt-project-"));
	const read = pi.createReadTool(cwd);
	const skills = loader.getSkills().skills;
	const index = pi.formatSkillsForPrompt(skills);
	for (const { name } of prompts.filter((p) => p.name.startsWith("pac-"))) {
		const expanded = expandPromptTemplate(`/${name} "two\nlines"`, prompts);
		if (!["pac-caveman", "pac-hello-world"].includes(name)) assert.ok(expanded.endsWith("two\nlines"), name);
		assert.doesNotMatch(expanded, /(?:^|[\s`])skills\/pac-/);
		const references = new Set([...expanded.matchAll(/`(pac-[\w-]+)`/g)].map((m) => m[1]));
		if (skills.some((s) => s.name === name && !s.disableModelInvocation)) assert.ok(references.has(name), name);
		for (const skill of references) {
			const file = skills.find((s) => s.name === skill)?.filePath;
			assert.ok(file && index.includes(`<location>${file}</location>`), `${name}: missing ${skill} in Pi's index`);
			const local = `skills/${skill}/SKILL.md`;
			await mkdir(path.dirname(path.join(cwd, local)), { recursive: true });
			await writeFile(path.join(cwd, local), "DECOY");
			assert.equal((await read.execute("index", { path: file })).content[0].text, await readFile(path.join(repoRoot, local), "utf8"));
		}
	}
});

// Follow the shipped references with Pi's read tool and real subprocesses.
// This checks resource identity and execution, not a model's choice of route.
test("package helpers run outside the package with conflicting project files", async () => {
	const alias = path.join(fixtureRoot, "linked package");
	await symlink(installedPackageDir, alias, "dir");
	const cwd = await mkdtemp(path.join(fixtureRoot, "downstream-"));
	const read = pi.createReadTool(cwd);
	const contents = async (file) => (await read.execute("fixture", { path: file })).content[0].text;
	for (const file of [
		"skills/pac-review-standards-spec/SKILL.md", "skills/pac-librarian/checkout.sh",
		"skills/pac-upstream-checkpoints/scripts/registry-scope.mjs", "checkout.sh",
		"lib/pi-session-discovery.ts", "lib/pi-session-telemetry.ts", "session.mjs",
	]) {
		await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
		await writeFile(path.join(cwd, file), "DECOY");
		assert.equal(await contents(file), "DECOY");
	}
	const registry = ".pac/upstream-sources.yaml";
	await mkdir(path.join(cwd, ".pac"));
	await writeFile(path.join(cwd, registry), "local_artifacts: [{id: wanted}, {id: unrelated}]\n");
	const sessions = path.join(cwd, "synthetic sessions");
	await mkdir(sessions);
	const selected = path.join(sessions, "selected.jsonl");
	const header = JSON.stringify({ type: "session", id: "selected", cwd });
	const message = JSON.stringify({ type: "message", message: { role: "user", content: "private".repeat(50) } });
	await writeFile(selected, [header, ...Array(25).fill(message)].join("\n"));
	const other = path.join(sessions, "other.jsonl");
	await writeFile(other, JSON.stringify({ type: "session", id: "other", cwd: fixtureRoot }));

	for (const pkg of [installedPackageDir, alias]) {
		const loader = await createLoader(pkg);
		const skills = loader.getSkills().skills;
		const index = pi.formatSkillsForPrompt(skills);
		async function indexed(name) {
			const { filePath } = skills.find((s) => s.name === name);
			assert.ok(index.includes(`<location>${filePath}</location>`));
			return filePath;
		}
		const commit = await indexed("pac-commit");
		const core = await contents(commit);
		const source = path.join(repoRoot, "skills/pac-commit");
		assert.equal(core, await readFile(path.join(source, "SKILL.md"), "utf8"));
		for (const [, reference] of core.matchAll(/\]\(([^)]+\.md)\)/g)) {
			const installed = path.resolve(path.dirname(commit), reference);
			assert.equal(await contents(installed), await readFile(path.join(source, reference), "utf8"));
		}

		const review = await indexed("pac-review");
		const [, spec] = (await contents(review)).match(/\]\(([^)]+pac-review-standards-spec\/SKILL\.md)\)/);
		assert.equal(await realpath(path.resolve(path.dirname(review), spec)),
			await realpath(await indexed("pac-review-standards-spec")));

		const checkpoints = await indexed("pac-upstream-checkpoints");
		const instructions = await contents(checkpoints);
		const [, script, input] = instructions.match(/node "\$SKILL_DIR\/([^"]+)" (\S+) <id>/);
		const extractor = path.resolve(path.dirname(checkpoints), script);
		const { stdout } = await execFileAsync(process.execPath, [extractor, input, "wanted"], { cwd });
		assert.match(stdout, /id: wanted/);
		assert.doesNotMatch(stdout, /unrelated/);
		const [, checkout] = instructions.match(/bash "\$SKILL_DIR\/([^"]+)"/);
		const librarian = path.resolve(path.dirname(checkpoints), checkout);
		assert.equal(await realpath(librarian), await realpath(path.join(path.dirname(await indexed("pac-librarian")), "checkout.sh")));
		assert.match((await execFileAsync("bash", [librarian, "--help"], { cwd })).stdout, /Usage: checkout/);

		const skill = path.join(pkg, "skills/pac-session-review/SKILL.md");
		const [, helper] = (await contents(skill)).match(/node "\$SKILL_DIR\/([^"]+)"/);
		const run = async (...args) => JSON.parse((await execFileAsync(process.execPath,
			[path.resolve(path.dirname(skill), helper), ...args],
			{ cwd, env: { ...process.env, PI_SESSION_FILE: other } })).stdout);
		const metadata = await run("discover", sessions, cwd);
		assert.deepEqual(metadata.map((s) => s.filePath), [selected]);
		assert.doesNotMatch(JSON.stringify(metadata), /private/);
		const first = await run("events", selected);
		assert.equal(first.events.length, 24);
		assert.equal(first.events[0].text.length, 240);
		assert.equal(first.nextStartSequence, 25);
		const later = await run("events", selected, "25");
		assert.deepEqual(later.events.map((e) => e.sequence), [25]);
		await assert.rejects(run("events"));
	}
});

// Exercise Pi's pinned diff, replay and request formatter without a provider or credentials.
async function offlineTranscript() {
	const packages = path.join(consumerDir, "node_modules", "@earendil-works");
	const { buildSystemPrompt, buildSystemPromptSections, diffSystemPromptSections } =
		await import(pathToFileURL(path.join(packages, "pi-coding-agent/dist/core/system-prompt.js")));
	const { getCurrentSystemMessage, getCurrentSystemPrompt } =
		await import(pathToFileURL(path.join(packages, "pi-ai/dist/index.js")));
	const { prepareResponsesPrompt } =
		await import(pathToFileURL(path.join(packages, "pi-ai/dist/api/openai-responses-shared.js")));
	const messages = [];
	const instructions = (supportsMidConvoSystemMessages) => prepareResponsesPrompt(
		{ input: ["text"], provider: "openai", api: "openai-responses", id: "fixture" },
		{ messages }, new Set(), { supportsMidConvoSystemMessages },
	).input.filter((item) => item.role === "system").map((item) => item.content);

	return async (runner, options, custom = false) => {
		const trigger = custom
			? { messageType: "custom", message: { customType: "fixture", content: "Continue", display: false } }
			: { messageType: "user", prompt: "test" };
		const { systemPromptOptions } = await runner.emitBeforeAgentStart(trigger, options);
		assert.equal(systemPromptOptions.forceSystemPrompt, undefined);
		assert.equal(systemPromptOptions.appendSystemPrompt, options.appendSystemPrompt ?? "");
		const sections = buildSystemPromptSections(systemPromptOptions);
		const patch = diffSystemPromptSections(getCurrentSystemMessage(messages)?.sections ?? {}, sections);
		if (patch) messages.push({ role: "system", content: "", sections: patch, timestamp: messages.length });
		messages.push({ role: "user", content: custom ? "Continue" : "test", timestamp: messages.length });
		const current = getCurrentSystemPrompt(messages);
		assert.deepEqual(getCurrentSystemMessage(messages).sections, sections);
		assert.deepEqual(instructions(false), [current]);
		return { current, fresh: buildSystemPrompt(systemPromptOptions), patch, history: instructions(true) };
	};
}

test("installed workflow guidance follows Pi's selected package across reloads", async (t) => {
	const cwd = path.join(fixtureRoot, "unrelated");
	const agentDir = path.join(fixtureRoot, "workflow-agent");
	await mkdir(cwd);
	await mkdir(agentDir);
	const other = await copyInstalledPackage("other-mypac");
	const alias = path.join(fixtureRoot, "linked-mypac");
	await symlink(installedPackageDir, alias, "dir");
	const pkg = (source, filters = {}) => ({ source, extensions: ["extensions/shared-append-system/index.ts"], ...filters });
	const configure = (packages) => writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ packages }));
	await configure([pkg(alias), pkg(other)]);
	const { session } = await pi.createAgentSession({ cwd, agentDir, sessionManager: pi.SessionManager.inMemory(cwd) });
	t.after(() => session.dispose());
	await session.bindExtensions({ mode: "print" });
	const core = path.join(consumerDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core");
	const turn = await offlineTranscript();
	let result;
	const { buildContextViewData, estimateTokens } = await import(pathToFileURL(path.join(other, "extensions/context/data.ts")));
	async function checkContext(prompt, block) {
		const data = await buildContextViewData(
			{ getCommands: () => [], getActiveTools: () => [], getAllTools: () => [] },
			{ cwd, getSystemPrompt: () => session.systemPrompt, getContextUsage: () => null, sessionManager: session.sessionManager },
			[], new Set(), prompt,
		);
		assert.equal(data.systemBreakdown.totalTokens, estimateTokens(prompt ?? session.systemPrompt));
		assert.deepEqual(data.systemBreakdown.sharedInstructions, block ? {
			path: block.match(/<shared_append_system_instructions path="([^"]+)">/)[1],
			tokens: estimateTokens(block),
		} : null);
	}
	const { expandPromptTemplate } = await import(pathToFileURL(path.join(core, "prompt-templates.js")));
	async function roots(packages) {
		if (packages) {
			await configure(packages);
			await session.reload();
		}
		await checkContext();
		result = await turn(session.extensionRunner, { cwd, appendSystemPrompt: "" });
		await checkContext(result.fresh, result.fresh.match(/<shared_append_system_context>[^]*?<\/shared_append_system_context>/)?.[0]);
		assert.ok((result.current.match(/<shared_append_system_context>/g) ?? []).length <= 1);
		return [...result.current.matchAll(/^MYPAC_PACKAGE_ROOT: (.+)$/gm)].map((m) => m[1]);
	}

	const [root, ...duplicates] = await roots();
	assert.deepEqual(duplicates, []);
	assert.ok(root && path.isAbsolute(root), "expected an absolute workflow root");
	assert.equal(await realpath(root), await realpath(installedPackageDir));
	assert.ok(result.current.includes(`<shared_append_system_instructions path="${path.join(root, "shared/SHARED_APPEND_SYSTEM.md")}">`));
	const reversed = await roots([pkg(other, { prompts: [], skills: [] }), pkg(alias)]);
	assert.deepEqual(reversed, [root]);
	const read = pi.createReadTool(cwd);
	const input = "First line\n  second line";
	const hidden = session.resourceLoader.getSkills().skills.filter((skill) => skill.disableModelInvocation);
	assert.equal(hidden.length, 6);
	for (const name of [...hidden.map((skill) => skill.name), "pac-llat"]) {
		const prompt = expandPromptTemplate(`/${name} "${input}"`, session.promptTemplates);
		assert.ok(prompt.endsWith(`**Provided arguments**: ${input}`));
		const targets = [...prompt.matchAll(/`MYPAC_PACKAGE_ROOT\/(skills\/[\w-]+\/SKILL\.md)`/g)].map((m) => m[1]);
		const expected = name === "pac-llat" ? hidden.filter((s) => s.name !== "pac-session-review") : [{ name }];
		assert.deepEqual(targets.sort(), expected.map((s) => `skills/${s.name}/SKILL.md`).sort());
		// Exercise the symbolic reference as instructed; this does not measure model compliance.
		for (const target of targets) {
			await mkdir(path.dirname(path.join(cwd, target)), { recursive: true });
			await writeFile(path.join(cwd, target), "Wrong workflow");
			assert.equal((await read.execute("local", { path: target })).content[0].text, "Wrong workflow");
			const installed = await read.execute("installed", { path: path.join(root, target) });
			assert.equal(installed.content[0].text, await readFile(path.join(repoRoot, target), "utf8"));
		}
	}

	assert.deepEqual(await roots([pkg(alias, { extensions: [] }), pkg(other)]), [], "foreign extension");
	assert.ok(result.history[0].includes(root));
	assert.ok(result.history.at(-1).includes('Updated system prompt section "shared_append_system_context"'));
	assert.deepEqual(await roots([pkg(alias, { extensions: [] })]), [], "disabled");
	assert.ok(result.history.at(-1).includes('Removed system prompt section "shared_append_system_context"'));
	assert.deepEqual(await roots([pkg(other)]), [await realpath(other)]);
	assert.ok(!result.current.includes(root));
	assert.ok(result.history[0].includes(root));
	assert.ok(result.history.at(-1).includes(await realpath(other)));
	assert.deepEqual(await roots([pkg(alias, { skills: [] })]), [], "missing skills");
	assert.deepEqual(await roots([pkg(alias, { skills: [] }), pkg(other)]), [], "foreign skills");
	assert.deepEqual(await roots([
		pkg(alias, { prompts: ["prompts/pac-explore.md"], skills: [], extensions: [] }),
		pkg(other, { skills: ["skills/pac-grill-me"] }),
	]), [], "a filtered skill must not hide a foreign prompt owner");
	assert.deepEqual(await roots([pkg(other, { extensions: [] })]), [], "no guidance extension");
	const filtered = await roots([
		pkg(other, { prompts: ["prompts/pac-explore.md"], skills: ["skills/pac-explore"] }),
		pkg(alias, { prompts: [], skills: ["skills/pac-grill-me"] }),
	]);
	assert.deepEqual(await Promise.all(filtered.map((p) => realpath(p))), [await realpath(other)]);
	await rm(path.join(other, "shared/SHARED_APPEND_SYSTEM.md"));
	assert.deepEqual(await roots([pkg(other)]), []);
	assert.ok(!result.current.includes("<shared_append_system_context>"));
	assert.ok(result.current.includes("Be terse; avoid restating existing context unless it is necessary."));
});

test("installed sections survive every hook order, turn change and Pi preamble", async (t) => {
	const source = await copyInstalledPackage("composition-package");
	const cwd = await mkdtemp(path.join(fixtureRoot, "composition-"));
	const agentDir = path.join(cwd, "agent");
	await mkdir(agentDir);
	const extensions = ["shared-append-system", "personas"].map((name) => `extensions/${name}/index.ts`);
	await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [{ source, extensions }] }));
	const { session } = await pi.createAgentSession({ cwd, agentDir, sessionManager: pi.SessionManager.inMemory(cwd) });
	t.after(() => session.dispose());
	await session.bindExtensions({ mode: "print" });
	const runner = session.extensionRunner;
	const persona = (name) => runner.getCommand("persona").handler(name, {
		ui: { setStatus() {}, notify() {}, theme: { fg: (_color, text) => text } },
	});
	const loaded = session.resourceLoader.getExtensions().extensions;
	const shared = loaded.find((ext) => ext.path.includes("/shared-append-system/"));
	const personas = loaded.find((ext) => ext.path.includes("/personas/"));
	let value;
	const peer = { path: "peer", handlers: new Map([["before_agent_start", [({ systemPromptOptions }) => {
		if (value) systemPromptOptions.sections.peer = value;
	}]]]) };
	const canonical = (await readFile(path.join(repoRoot, "shared/SHARED_APPEND_SYSTEM.md"), "utf8")).trim();
	const steering = "Be terse; avoid restating existing context unless it is necessary.";
	const options = { cwd, appendSystemPrompt: "Global append\n\nLocal append",
		contextFiles: [{ path: path.join(cwd, "AGENTS.md"), content: "Project policy" }], customPrompt: "Custom preamble" };

	for (const order of ["SPX", "SXP", "PSX", "PXS", "XSP", "XPS"]) {
		const hooks = [...order].map((key) => ({ S: shared, P: personas, X: peer })[key]);
		const ordered = new pi.ExtensionRunner(hooks, session.resourceLoader.getExtensions().runtime,
			cwd, session.sessionManager, session.modelRegistry);
		const turn = await offlineTranscript();
		let previous;
		let active;
		for (const [name, next, changed] of [
			["off", "Peer A"], [null, "Peer A", "repeat"], ["rick", "Peer A", "mypac_persona"],
			[null, "Peer B", "peer"], ["off", "Peer B", "mypac_persona"], [null, null, "peer"],
			["rick", null, "mypac_persona"], [null, "Peer A", "peer"],
		]) {
			if (name) {
				await persona(name);
				active = name === "rick";
			}
			value = next;
			const result = await turn(ordered, options, changed === "repeat");
			for (const text of [result.current, result.fresh]) {
				for (const part of [canonical, steering, "<shared_append_system_context>", "MYPAC_PACKAGE_ROOT: ",
					options.appendSystemPrompt, "Project policy", options.customPrompt]) {
					assert.equal(text.split(part).length, 2, order);
				}
				assert.equal(text.split("## Active Persona: rick").length, active ? 2 : 1);
				assert.deepEqual(text.match(/Peer [AB]/g) ?? [], next ? [next] : []);
			}
			if (previous) {
				assert.equal(result.history[0], previous.history[0]);
				if (changed === "repeat") {
					assert.equal(result.patch, undefined);
					assert.deepEqual(result.history, previous.history);
				} else {
					assert.deepEqual(Object.keys(result.patch), [changed]);
					const action = result.patch[changed] === null ? "Removed" : "Updated";
					assert.ok(result.history.at(-1).includes(`${action} system prompt section "${changed}"`));
					if (action === "Removed" && changed === "mypac_persona") {
						assert.ok(result.history.some((text) => text.includes("## Active Persona: rick")));
					}
					const prefix = previous.current.split(`<${changed}>`)[0].trimEnd();
					assert.ok(result.current.startsWith(prefix));
				}
			}
			previous = result;
		}
	}
	for (let mask = 0; mask < 8; mask++) {
		const turn = await offlineTranscript();
		const { current } = await turn(runner, {
			cwd, appendSystemPrompt: mask & 1 ? options.appendSystemPrompt : "",
			contextFiles: mask & 2 ? options.contextFiles : [], customPrompt: mask & 4 ? options.customPrompt : undefined,
		});
		assert.equal(current.includes(options.appendSystemPrompt), Boolean(mask & 1));
		assert.equal(current.includes("Project policy"), Boolean(mask & 2));
		assert.equal(current.startsWith(options.customPrompt), Boolean(mask & 4));
		for (const part of [canonical, steering, "## Active Persona: rick"]) assert.equal(current.split(part).length, 2);
	}
});
