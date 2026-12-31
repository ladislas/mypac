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
	"codex", "compact-verification-output", "context", "footer", "headroom", "notify",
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
});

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
	const { buildSystemPrompt } = await import(pathToFileURL(path.join(core, "system-prompt.js")));
	const { expandPromptTemplate } = await import(pathToFileURL(path.join(core, "prompt-templates.js")));
	async function roots(packages) {
		if (packages) {
			await configure(packages);
			await session.reload();
		}
		const { systemPromptOptions } = await session.extensionRunner.emitBeforeAgentStart(
			{ messageType: "user", prompt: "test" }, { skills: session.resourceLoader.getSkills().skills, cwd },
		);
		return [...buildSystemPrompt(systemPromptOptions).matchAll(/^MYPAC_PACKAGE_ROOT: (.+)$/gm)].map((m) => m[1]);
	}

	const [root, ...duplicates] = await roots();
	assert.deepEqual(duplicates, []);
	assert.ok(root && path.isAbsolute(root), "expected an absolute workflow root");
	assert.equal(await realpath(root), await realpath(installedPackageDir));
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
});

test("installed persona and append-system resources compose into the system prompt", async () => {
	const packageDir = await copyInstalledPackage("composition-package");
	// Personas are mypac-managed resources, and append-system composition is extension behavior;
	// Pi exposes neither through a package-level API, so validate their installed extension seams directly.
	const personaHelpers = await import(pathToFileURL(path.join(packageDir, "extensions", "personas", "helpers.ts")));
	const appendHelpers = await import(pathToFileURL(path.join(packageDir, "extensions", "shared-append-system", "prompt.ts")));
	const personas = await personaHelpers.loadPersonas(packageDir);
	assert.deepEqual(personas.map((persona) => persona.name), ["rick"]);

	const sharedPath = path.join(packageDir, "shared", "SHARED_APPEND_SYSTEM.md");
	const sharedContent = await readFile(sharedPath, "utf8");
	assert.equal(sharedContent, await readFile(path.join(repoRoot, "shared", "SHARED_APPEND_SYSTEM.md"), "utf8"));
	assert.ok(sharedContent.trim().length > 0);
	const sharedBlock = appendHelpers.formatSharedAppendSystemPrompt(sharedContent, sharedPath);
	const appendPrompt = "Consumer append-system prompt";
	const composed = appendHelpers.insertSharedAppendSystemPrompt(`Pi base\n\n${appendPrompt}`, sharedBlock, appendPrompt);
	assert.ok(composed.includes(`\n${sharedContent.trim()}\n`), "installed instructions must survive composition verbatim");
	assert.ok(composed.indexOf(sharedContent.trim()) < composed.indexOf(appendPrompt));
	assert.ok(composed.indexOf("Pi base") < composed.indexOf("<shared_append_system_context>"));
	assert.ok(composed.indexOf("<shared_append_system_context>") < composed.indexOf(appendPrompt));
});
