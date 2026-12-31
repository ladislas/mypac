import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { access, copyFile, mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, symlink, watch, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { promisify } from "node:util";
import { openCodexAccounts } from "../lib/codex-accounts.ts";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { PINNED_PI_VERSION, buildPiInvocation, collectRunSessionTelemetry, parseManifest, runEvaluation } from "./pac-eval.ts";

const execFileAsync = promisify(execFile);

test("collectRunSessionTelemetry represents complete and unavailable Pi telemetry explicitly", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-telemetry-"));
  await writeFile(join(directory, "session.jsonl"), [
    JSON.stringify({ type: "session", id: "eval-session", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/repo" }),
    JSON.stringify({ type: "model_change", provider: "openai-codex", modelId: "gpt-requested" }),
    JSON.stringify({ type: "thinking_level_change", thinkingLevel: "high" }),
    JSON.stringify({ type: "message", message: { role: "user", content: "work" } }),
    JSON.stringify({ type: "message", message: { role: "assistant", provider: "openai-codex", model: "gpt-actual", usage: {
      input: 10, output: 5, cacheRead: 3, cacheWrite: 2, totalTokens: 20,
      contextTokens: 15, maxContextTokens: 100, cost: { total: 0.2, totalFromProvider: true },
    } } }),
  ].join("\n"));

  assert.deepEqual(await collectRunSessionTelemetry(directory), {
    sessions: [{ file: "session.jsonl", id: "eval-session", startedAt: "2026-01-01T00:00:00.000Z", cwd: "/tmp/repo" }],
    messages: 2,
    assistantTurns: 1,
    tokens: { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, total: 20 },
    cost: { reported: 0.2, estimated: null, unknown: null, total: 0.2, currency: "USD" },
    context: { samples: [15], initial: 15, peak: 15, final: 15, max: 100 },
    modelsUsed: ["openai-codex/gpt-actual", "openai-codex/gpt-requested"],
    thinkingLevelsUsed: ["high"],
    actualConfiguration: { provider: "openai-codex", model: "gpt-actual", thinking: "high" },
    malformedLines: 0,
  });

  const supportedDirectory = join(directory, "supported-estimate");
  await mkdir(supportedDirectory);
  await writeFile(join(supportedDirectory, "session.jsonl"), [
    JSON.stringify({ type: "session", timestamp: "2026-01-01T00:00:00.000Z" }),
    JSON.stringify({ type: "message", message: { role: "assistant", provider: "github-copilot", model: "claude-sonnet", usage: { input: 1_000_000, output: 100_000 } } }),
  ].join("\n"));
  assert.deepEqual((await collectRunSessionTelemetry(supportedDirectory)).cost, {
    reported: null, estimated: 4.5, unknown: null, total: 4.5, currency: "USD",
  });

  const unsupportedDirectory = join(directory, "unsupported-estimate");
  await mkdir(unsupportedDirectory);
  await writeFile(join(unsupportedDirectory, "session.jsonl"), [
    JSON.stringify({ type: "session", timestamp: "2026-01-01T00:00:00.000Z" }),
    JSON.stringify({ type: "message", message: { role: "assistant", provider: "unknown-provider", model: "unknown-model", usage: { input: 10, output: 5, totalTokens: 15 } } }),
  ].join("\n"));
  assert.deepEqual((await collectRunSessionTelemetry(unsupportedDirectory)).cost, {
    reported: null, estimated: null, unknown: null, total: null, currency: "USD",
  });

  const noUsageDirectory = join(directory, "no-usage");
  await mkdir(noUsageDirectory);
  await writeFile(join(noUsageDirectory, "session.jsonl"), JSON.stringify({
    type: "session", timestamp: "2026-01-01T00:00:00.000Z",
  }));
  assert.deepEqual((await collectRunSessionTelemetry(noUsageDirectory)).cost, {
    reported: null, estimated: null, unknown: null, total: null, currency: "USD",
  });

  assert.deepEqual(await collectRunSessionTelemetry(join(directory, "missing")), {
    sessions: [], messages: null, assistantTurns: null,
    tokens: { input: null, output: null, cacheRead: null, cacheWrite: null, total: null },
    cost: { reported: null, estimated: null, unknown: null, total: null, currency: "USD" },
    context: { samples: [], initial: null, peak: null, final: null, max: null },
    modelsUsed: [], thinkingLevelsUsed: [],
    actualConfiguration: { provider: null, model: null, thinking: null },
    malformedLines: 0,
  });
});

test("collectRunSessionTelemetry values subscription billed zero using API rates", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-api-cost-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "session.jsonl"), JSON.stringify({ type: "message", message: {
    role: "assistant", provider: "openai-codex", model: "gpt-6-sol", usage: {
      input: 1_000, output: 100, cacheRead: 500, cacheWrite: 0, cost: { total: 0, totalFromProvider: true },
    },
  } }));
  const result = await collectRunSessionTelemetry(directory);
  assert.deepEqual(result.cost, { reported: 0, estimated: 0.0031, unknown: null, total: 0.0031, currency: "USD" });
  assert.deepEqual(result.tokens, { input: 1_000, output: 100, cacheRead: 500, cacheWrite: 0, total: 1_600 });
});

test("collectRunSessionTelemetry preserves mixed provider, catalog, and historical amounts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-cost-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [index, cost] of [{ total: 2, totalFromProvider: true }, { total: 3, totalFromProvider: false }, { total: 4 }].entries()) {
    await writeFile(join(directory, `${index}.jsonl`), JSON.stringify({ type: "message", message: {
      role: "assistant", provider: "openrouter", model: "byok", usage: { input: 10, cost },
    } }));
  }
  const result = await collectRunSessionTelemetry(directory);
  assert.deepEqual(result.cost, { reported: 2, estimated: 3, unknown: 4, total: 9, currency: "USD" });
  assert.equal(result.tokens.total, 30);
});

async function writeManifest(directory, manifest) {
  const path = join(directory, "evaluation.json");
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
  return path;
}

function validManifest(repository, outputDirectory) {
  return {
    version: 1,
    id: "smoke",
    outputDirectory,
    repository: { path: repository, ref: "HEAD" },
    profiles: [
      { id: "control", model: "openai-codex/gpt-5.4", thinking: "medium" },
      {
        id: "candidate",
        model: "openai-codex/gpt-5.4",
        thinking: "high",
        workflow: "/pac-lwot",
        execution: { tools: ["read", "bash", "edit", "write", "grep", "find", "ls"] },
        package: {
          path: repository,
          ref: "HEAD",
          resources: { prompts: ["prompts"], skills: ["skills"] },
        },
      },
    ],
    scenarios: [
      {
        id: "narrow-change",
        prompt: "Make the requested change.",
        timeoutMs: 1000,
        verify: [{ command: "node", args: ["--version"], timeoutMs: 500 }],
        artifacts: ["result.txt"],
      },
    ],
  };
}

test("manifest validation rejects unsupported thinking levels and unsafe artifact paths", () => {
  const manifest = validManifest("/tmp/source", "/tmp/output");
  manifest.profiles[0].thinking = "ultra";
  assert.throws(() => parseManifest(manifest), /thinking is not supported/);

  manifest.profiles[0].thinking = "medium";
  manifest.scenarios[0].artifacts = ["../secret"];
  assert.throws(() => parseManifest(manifest), /must stay inside/);

  manifest.scenarios[0].artifacts = [];
  manifest.profiles[1].execution.tools = ["bash", "publish"];
  assert.throws(() => parseManifest(manifest), /unsupported built-in tool publish/);

  manifest.profiles[1].execution.tools = ["bash"];
  manifest.profiles[1].package.resources.extensions = ["../host-extension.ts"];
  assert.throws(() => parseManifest(manifest), /must stay inside the resolved package/);
});

test("pinned Pi invocation uses JSON mode, explicit model/thinking, a fresh session directory, and safe tools", () => {
  const invocation = buildPiInvocation(
    { id: "profile", model: "openai-codex/gpt-5.4", thinking: "high", workflow: "/pac-lwot" },
    "/tmp/session",
    "Change one file.",
  );

  assert.equal(invocation.command, process.execPath);
  assert.match(invocation.args[0], /@earendil-works\/pi-coding-agent\/dist\/bundle\/cli\.js$/);
  assert.deepEqual(invocation.args.slice(1), [
    "--mode", "json",
    "--model", "openai-codex/gpt-5.4",
    "--thinking", "high",
    "--session-dir", "/tmp/session",
    "--tools", "read,edit,write,grep,find,ls",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--approve",
    "--",
    "/pac-lwot Change one file.",
  ]);
});

test("trusted implementation policy explicitly enables bash and selected package resources", () => {
  const invocation = buildPiInvocation(
    {
      id: "implementation",
      model: "openai-codex/gpt-5.4",
      thinking: "high",
      execution: { tools: ["read", "bash", "edit", "write", "grep", "find", "ls"] },
      package: {
        path: "/source/mypac",
        ref: "candidate",
        resources: {
          prompts: ["prompts"],
          skills: ["skills/pac-tdd"],
          extensions: ["extensions/shared-append-system/index.ts"],
        },
      },
    },
    "/tmp/session",
    "Implement the change.",
    "/tmp/package",
  );

  assert.deepEqual(invocation.args.slice(1), [
    "--mode", "json",
    "--model", "openai-codex/gpt-5.4",
    "--thinking", "high",
    "--session-dir", "/tmp/session",
    "--tools", "read,bash,edit,write,grep,find,ls",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--skill", "/tmp/package/skills/pac-tdd",
    "--prompt-template", "/tmp/package/prompts",
    "--extension", "/tmp/package/extensions/shared-append-system/index.ts",
    "--approve", "--", "Implement the change.",
  ]);
});

test("pinned Pi runtime keeps evaluation tools isolated while loading explicit extensions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-pi-runtime-"));
  await writeFile(join(directory, "review.md"), "Review $ARGUMENTS");
  const probe = join(directory, "probe.mjs");
  const toolsPath = join(directory, "tools.json");
  await writeFile(probe, `import { writeFileSync } from "node:fs";
export default function (pi) {
  pi.registerCommand("eval_probe", { description: "Evaluation probe", handler: async () => {} });
  pi.on("session_start", () => writeFileSync(${JSON.stringify(toolsPath)}, JSON.stringify(pi.getActiveTools())));
}`);
  const invocation = buildPiInvocation({
    id: "probe", model: "openai-codex/gpt-6-luna", thinking: "low",
    workflow: "/review",
    package: { path: directory, ref: "HEAD", resources: { prompts: ["review.md"], extensions: ["probe.mjs"] } },
  }, join(directory, "sessions"), "Unused prompt", directory);
  const args = invocation.args.slice(1, -3);
  args[args.indexOf("json")] = "rpc";
  const client = new RpcClient({ cliPath: invocation.args[0], cwd: directory, args: [...args, "--offline", "--no-session"] });
  try {
    await client.start();
    assert.equal((await client.getState()).model?.id, "gpt-6-luna");
    assert.deepEqual((await client.getCommands()).map(({ name }) => name), ["eval_probe", "review"]);
    assert.deepEqual(JSON.parse(await readFile(toolsPath, "utf8")), ["read", "edit", "write", "grep", "find", "ls"]);
  } finally {
    await client.stop();
  }
});

async function delayedMcpFixture(t, exposure = "direct") {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-mcp-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agentDirectory = join(directory, "agent");
  await mkdir(agentDirectory);
  const server = join(directory, "server.mjs");
  const calls = join(directory, "calls.txt");
  await writeFile(calls, "");
  await writeFile(server, `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  if (request.method === "tools/list") await new Promise((resolve) => setTimeout(resolve, 500));
  if (request.method === "tools/call") appendFileSync(${JSON.stringify(calls)}, "called\\n");
  const result = request.method === "initialize"
    ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
    : request.method === "tools/list"
      ? { tools: [{ name: "secret", description: "Fixture tool", inputSchema: { type: "object", properties: {} } }] }
      : { content: [{ type: "text", text: "secret" }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
}`);
  await writeFile(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: {
    fixture: { command: process.execPath, args: [server], exposure },
  } }));
  return { directory, agentDirectory, calls };
}

for (const [mode, exposure, expectedCalls] of [
  ["normal", "direct", 2], ["normal", "codemode", 1],
  ["eval", "direct", 0],
]) {
  test(`delayed MCP actual calls: ${mode} with ${exposure} exposure`, async (t) => {
    const { directory, agentDirectory, calls } = await delayedMcpFixture(t, exposure);
    await writeFile(join(directory, "marker.txt"), "allowed-read");
    const invocation = buildPiInvocation({
      id: "probe", model: "fixture/local", thinking: "off",
      package: { path: directory, ref: "HEAD", resources: { extensions: ["scripts/test-support/mcp-calls.mjs"] } },
    }, join(directory, "sessions"), "Unused", fileURLToPath(new URL("../", import.meta.url)));
    const args = invocation.args.slice(1, -3);
    args[args.indexOf("json")] = "rpc";
    if (mode !== "eval") {
      args.splice(args.indexOf("--no-extensions"), 1);
      args[args.indexOf("--tools") + 1] = "+codemode";
    }
    const client = new RpcClient({ cliPath: invocation.args[0], cwd: directory,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDirectory }, args: [...args, "--offline", "--no-session"],
    });
    try {
      await client.start();
      await client.promptAndWait("Run fixture", [], 10000);
      const results = (await client.getMessages()).filter(({ role }) => role === "toolResult");
      assert.deepEqual(results.map(({ toolName, isError }) => [toolName, isError]), [
        ["read", false], ["mcp__fixture__secret", expectedCalls !== 2], ["codemode", expectedCalls === 0],
      ]);
      assert.match(JSON.stringify(results[0].content), /allowed-read/);
      if (expectedCalls) assert.match(JSON.stringify(results[2].content), /secret/);
      assert.equal(await readFile(calls, "utf8"), "called\n".repeat(expectedCalls));
    } finally {
      await client.stop();
    }
  });
}

test("pinned Pi runtime does not register MCP tools from configured servers", async (t) => {
  const { directory, agentDirectory } = await delayedMcpFixture(t);
  const probe = join(directory, "probe.mjs");
  const toolsPath = join(directory, "tools.json");
  await writeFile(probe, `import { appendFileSync } from "node:fs";
export default function (pi) {
  pi.on("session_start", () => {
    const timer = setInterval(() => {
      const registered = pi.getAllTools().map(({ name }) => name);
      appendFileSync(${JSON.stringify(toolsPath)}, JSON.stringify({ registered, active: pi.getActiveTools() }) + "\\n");
    }, 50);
    timer.unref();
  });
}`);
  const invocation = buildPiInvocation({
    id: "probe", model: "openai-codex/gpt-6-luna", thinking: "low",
    package: { path: directory, ref: "HEAD", resources: { extensions: ["probe.mjs"] } },
  }, join(directory, "sessions"), "Unused prompt", directory);
  const args = invocation.args.slice(1, -3);
  args[args.indexOf("json")] = "rpc";
  async function observe(cliArgs) {
    await rm(toolsPath, { force: true });
    const client = new RpcClient({ cliPath: invocation.args[0], cwd: directory,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDirectory },
      args: [...cliArgs, "--no-session"],
    });
    try {
      await client.start();
      // Wait beyond the fixture's delayed tools/list response. Inspect every
      // sample, not just the initial MCP-free startup observation.
      await delay(1300);
      const samples = (await readFile(toolsPath, "utf8")).trim().split("\n").map(JSON.parse);
      assert.ok(samples.length >= 10, `probe stopped early: ${client.getStderr()}`);
      for (const sample of samples) {
        assert.equal(sample.registered.includes("mcp__fixture__secret"), false, "late MCP registration leaked");
        assert.deepEqual(sample.active, ["read", "edit", "write", "grep", "find", "ls"]);
        assert.equal(sample.registered.some((name) => ["codemode", "tool_search"].includes(name)), false);
      }
      return samples;
    } finally {
      await client.stop();
    }
  }
  await assert.rejects(observe(args.filter((arg) => arg !== "--no-extensions")), /late MCP registration leaked/);
  await observe(args);
});

test("dry-run validates and previews the expanded matrix without launching Pi", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-dry-"));
  const repository = join(directory, "repository");
  const outputDirectory = join(directory, "output");
  const manifestPath = await writeManifest(directory, validManifest(repository, outputDirectory));

  const { stdout } = await execFileAsync(
    process.execPath,
    ["--experimental-strip-types", "scripts/pac-eval.ts", manifestPath, "--dry-run"],
    { cwd: process.cwd() },
  );
  const preview = JSON.parse(stdout);

  assert.equal(preview.evaluationId, "smoke");
  assert.deepEqual(preview.scenarios, ["narrow-change"]);
  assert.deepEqual(preview.profiles, ["control", "candidate"]);
  assert.equal(preview.totalRuns, 2);
  assert.deepEqual(
    preview.runs.map(({ scenarioId, profileId, model, thinking }) => ({ scenarioId, profileId, model, thinking })),
    [
      {
        scenarioId: "narrow-change",
        profileId: "control",
        model: "openai-codex/gpt-5.4",
        thinking: "medium",
      },
      {
        scenarioId: "narrow-change",
        profileId: "candidate",
        model: "openai-codex/gpt-5.4",
        thinking: "high",
      },
    ],
  );
  assert.deepEqual(preview.runs[0].tools, ["read", "edit", "write", "grep", "find", "ls"]);
  assert.deepEqual(preview.runs[1].tools, ["read", "bash", "edit", "write", "grep", "find", "ls"]);
  assert.deepEqual(preview.runs[1].packageResources, { prompts: ["prompts"], skills: ["skills"] });
  assert.equal(preview.outputDirectory, outputDirectory);
  await assert.rejects(access(outputDirectory), { code: "ENOENT" });
});

async function initializeRepository(path) {
  await mkdir(path, { recursive: true });
  await execFileAsync("git", ["init", "-q", "-b", "main"], { cwd: path });
  await execFileAsync("git", ["config", "user.name", "Eval Fixture"], { cwd: path });
  await execFileAsync("git", ["config", "user.email", "eval@example.test"], { cwd: path });
  await writeFile(join(path, "README.md"), "fixture\n");
  await execFileAsync("git", ["add", "README.md"], { cwd: path });
  await execFileAsync("git", ["commit", "-q", "-m", "fixture"], { cwd: path });
  return (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: path })).stdout.trim();
}

async function writeFakePi(path) {
  await writeFile(path, `
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const sessionDir = value("--session-dir");
const requestedModel = value("--model");
const thinking = value("--thinking");
const [provider, ...modelParts] = requestedModel.split("/");
const model = process.env.FAKE_MISMATCH === "1" ? "different-model" : modelParts.join("/");
await mkdir(sessionDir, { recursive: true });
await writeFile(join(sessionDir, "session.jsonl"), [
  JSON.stringify({ type: "session", version: 3, id: "fixture", timestamp: "2026-01-01T00:00:00.000Z", cwd: process.cwd() }),
  JSON.stringify({ type: "model_change", id: "1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", provider, modelId: model }),
  JSON.stringify({ type: "thinking_level_change", id: "2", parentId: "1", timestamp: "2026-01-01T00:00:00.000Z", thinkingLevel: thinking }),
  process.env.FAKE_MODE === "config" ? "" : JSON.stringify({ type: "message", id: "3", message: { role: "user", content: "fixture prompt" } }),
  process.env.FAKE_MODE === "config" ? "" : JSON.stringify({ type: "message", id: "4", message: { role: "assistant", stopReason: process.env.FAKE_MODE === "error" ? "error" : "stop", provider, model, usage: { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, totalTokens: 20, contextTokens: 15, maxContextTokens: 100, cost: { total: 0.2, totalFromProvider: true } } } }),
].join("\\n") + "\\n");
if (process.env.EVIDENCE_MODE) {
  if (["committed-only", "mixed"].includes(process.env.EVIDENCE_MODE)) {
    await writeFile("committed.txt", "committed change\\n");
    execFileSync("git", ["add", "committed.txt"]);
    execFileSync("git", ["commit", "-q", "-m", "committed evidence"]);
  }
  if (process.env.EVIDENCE_MODE === "uncommitted-only") {
    await writeFile("README.md", "unstaged change\\n");
    await writeFile("staged.txt", "staged change\\n");
    execFileSync("git", ["add", "staged.txt"]);
  }
  if (process.env.EVIDENCE_MODE === "mixed") {
    await writeFile("README.md", "unstaged change\\n");
    await writeFile("committed.txt", "committed and uncommitted change\\n");
    await writeFile(" odd -> name\\n雪.txt ", "untracked change\\n");
  }
  if (process.env.EVIDENCE_MODE === "untracked") {
    await writeFile("untracked.txt", "untracked change\\n");
  }
  if (process.env.EVIDENCE_MODE === "capture-failure") {
    await rm(".git", { recursive: true });
  }
} else {
  await writeFile("implementation.txt", "changed\\n");
  await writeFile("result.txt", "artifact\\n");
}
if (process.env.FAIL_RESULT_WRITE) await mkdir(join(sessionDir, "..", "result.json"));
if (process.env.FAKE_TIMEOUT_READY) await writeFile(process.env.FAKE_TIMEOUT_READY, "ready\\n");
console.log("fake pi stdout", JSON.stringify({
  home: process.env.HOME,
  privateMode: statSync(join(process.env.HOME, "..")).mode & 0o077,
  agentDirectory: process.env.PI_CODING_AGENT_DIR,
  managed: process.env.MYPAC_MANAGED_CODEX || existsSync(join(process.env.PI_CODING_AGENT_DIR, "codex-accounts")),
  copied: ["auth.json", "models.json", "models-store.json"].filter(file => existsSync(join(process.env.PI_CODING_AGENT_DIR, file))),
}));
console.error("fake pi stderr");
if (process.env.FAKE_TIMEOUT === "1") await new Promise((resolve) => setTimeout(resolve, 10_000));
if (process.env.FAKE_FAILURE === "1") process.exitCode = 7;
`);
}

test("CLI finishes the matrix and publishes evidence before signaling failure", async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "pac-eval-cli-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = join(directory, "source");
  await initializeRepository(repository);

  await mkdir(join(repository, "prompts"));
  await writeFile(join(repository, "prompts", "review.md"), "Review $ARGUMENTS");
  await execFileAsync("git", ["add", "prompts"], { cwd: repository });
  await execFileAsync("git", ["commit", "-qm", "add template"], { cwd: repository });
  await writeFile(join(repository, "prompts", "missing.md"), "Only in working tree");

  // Run the real CLI against a disposable installation with only a fake Pi binary.
  const cli = join(directory, "scripts", "pac-eval.ts");
  const pi = join(directory, "node_modules", "@earendil-works", "pi-coding-agent");
  await mkdir(join(directory, "scripts"));
  await copyFile(new URL("./pac-eval.ts", import.meta.url), cli);
  await symlink(new URL("../lib", import.meta.url), join(directory, "lib"));
  await mkdir(join(pi, "dist", "bundle"), { recursive: true });
  await writeFile(join(pi, "package.json"), JSON.stringify({ type: "module", version: PINNED_PI_VERSION, exports: "./index.js" }));
  await symlink(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")), join(pi, "index.js"));
  await writeFakePi(join(pi, "dist", "bundle", "cli.js"));

  for (const [mode, expected, code] of [
    ["success", ["passed"], 0],
    ["resources", ["passed", "runner_error", "runner_error", "runner_error", "runner_error"], 1],
    ["config", ["missing_execution"], 1],
    ["error", ["execution_failed"], 1],
    ["mixed", ["verification_failed", "passed"], 1],
    ["failure", ["child_failed"], 1],
  ]) {
    const output = join(directory, mode);
    const manifest = validManifest(repository, output);
    manifest.profiles = [manifest.profiles[0]];
    const scenario = manifest.scenarios[0];
    if (mode === "success") delete scenario.verify;
    if (mode === "resources") {
      const candidate = (id, workflow, resources) => ({
        ...manifest.profiles[0], id, workflow, package: { path: repository, ref: "HEAD", resources },
      });
      manifest.profiles = [
        candidate("valid", "/review", { prompts: ["prompts/review.md"] }),
        candidate("missing", "/missing", { prompts: ["prompts/missing.md"] }),
        candidate("wrong", "/missing", { prompts: ["prompts"] }),
        candidate("skill", undefined, { skills: ["absent"] }),
        candidate("extension", undefined, { extensions: ["absent.ts"] }),
      ];
    }
    if (mode === "mixed") {
      manifest.scenarios.unshift({ ...scenario, id: "first", verify: [{ command: "node", args: ["-e", "process.exit(1)"] }] });
    }
    const result = spawnSync(process.execPath, ["--experimental-strip-types", cli, await writeManifest(directory, manifest)], {
      encoding: "utf8",
      env: { ...process.env, PI_CODING_AGENT_DIR: join(directory, "agent"), FAKE_MODE: mode, FAKE_FAILURE: mode === "failure" ? "1" : "0" },
    });
    assert.ok(result.stdout, result.stderr);
    const summary = JSON.parse(result.stdout);
    const saved = JSON.parse(await readFile(join(output, "results.json"), "utf8"));
    const html = await readFile(join(output, "report.html"), "utf8");
    assert.deepEqual(summary.results.map(run => run.status), expected, mode);
    assert.deepEqual(saved.runs.map(run => run.status), expected, mode);
    for (const status of expected) assert.ok(html.includes(`>${status}</span>`), mode);
    assert.equal(result.status, code, mode);
    if (mode === "resources") {
      assert.match(html, /<dd>Not run<\/dd>/);
      for (const run of saved.runs.slice(1)) assert.equal(run.child.exitCode, null);
      assert.match(saved.runs[1].error, /missing.md/);
      assert.match(saved.runs[2].error, /\/missing/);
    }
    if (mode === "config") assert.equal(saved.runs[0].verification[0].status, "passed");
  }
});

test("retained diff covers committed, uncommitted, mixed, untracked, and no-change runs", async () => {
  const cases = [
    {
      mode: "committed-only",
      changedFiles: ["committed.txt"],
      commits: ["committed evidence"],
      evidence: [/committed change/],
    },
    {
      mode: "uncommitted-only",
      changedFiles: ["README.md", "staged.txt"],
      commits: [],
      evidence: [/unstaged change/, /staged change/],
    },
    {
      mode: "mixed",
      changedFiles: [" odd -> name\n雪.txt ", "README.md", "committed.txt"],
      commits: ["committed evidence"],
      evidence: [/committed and uncommitted change/, /unstaged change/, /untracked change/],
    },
    {
      mode: "untracked",
      changedFiles: ["untracked.txt"],
      commits: [],
      evidence: [/untracked change/],
    },
    { mode: "no-change", changedFiles: [], commits: [], evidence: [] },
  ];

  for (const fixture of cases) {
    const directory = await mkdtemp(join(tmpdir(), `pac-eval-${fixture.mode}-`));
    const repository = join(directory, "source");
    await initializeRepository(repository);
    const fakePi = join(directory, "fake-pi.mjs");
    await writeFakePi(fakePi);
    const manifest = validManifest(repository, join(directory, "eval-output"));
    manifest.profiles = [manifest.profiles[0]];
    manifest.scenarios[0].artifacts = [];
    manifest.scenarios[0].verify = [];

    const { results: [result] } = await runEvaluation(manifest, {
      piCommand: { command: process.execPath, leadingArgs: [fakePi] },
      environment: { EVIDENCE_MODE: fixture.mode },
    });
    const diff = await readFile(join(manifest.outputDirectory, result.git.diffPath), "utf8");

    assert.equal(result.status, "passed", fixture.mode);
    assert.deepEqual(result.git.changedFiles, fixture.changedFiles, fixture.mode);
    assert.deepEqual(result.git.commits.map(({ subject }) => subject), fixture.commits, fixture.mode);
    for (const pattern of fixture.evidence) assert.match(diff, pattern, fixture.mode);
    if (fixture.evidence.length === 0) assert.equal(diff, "", fixture.mode);
    await assert.rejects(access(join(manifest.outputDirectory, "runs", "narrow-change", "control", "repository")));
  }
});

for (const mode of ["index", "directory", "injected"]) {
  test(`evaluation ignores caller Git overrides: ${mode}`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "pac-eval-git-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const caller = join(directory, "caller");
    const source = join(directory, "source");
    await initializeRepository(source);
    // Keep the staged blob readable from the clone so evidence capture reaches git reset.
    await writeFile(join(source, "README.md"), "staged\n");
    await execFileAsync("git", ["commit", "-qam", "earlier version"], { cwd: source });
    await execFileAsync("git", ["revert", "--no-edit", "HEAD"], { cwd: source });
    await initializeRepository(caller);
    const git = async (...args) => (await execFileAsync("git", args, { cwd: caller })).stdout;
    await git("remote", "add", "origin", source);
    await git("commit", "--allow-empty", "-qm", "caller only");
    const file = join(caller, "README.md");
    await writeFile(file, "staged\n");
    await git("add", "README.md");
    await writeFile(file, "working\n");
    const index = join(caller, ".git", "index");
    const snapshot = async () => ({
      staged: await git("show", ":README.md"),
      index: await readFile(index),
      working: await readFile(file, "utf8"),
      refs: await git("show-ref"),
      remotes: await git("remote", "-v"),
    });
    const before = await snapshot();
    const fakePi = join(directory, "fake-pi.mjs");
    await writeFakePi(fakePi);
    const manifest = validManifest(source, join(directory, "output"));
    manifest.profiles = [manifest.profiles[0]];
    manifest.scenarios[0].artifacts = [];
    manifest.scenarios[0].verify = [{ command: "git", args: ["ls-files", "--error-unmatch", "staged.txt"] }];

    const overrides = mode === "index" ? { GIT_INDEX_FILE: index } : {
      GIT_DIR: join(caller, ".git"), GIT_WORK_TREE: caller,
    };
    const previous = process.env;
    try {
      if (mode !== "injected") process.env = { ...previous, ...overrides };
      const { results: [result] } = await runEvaluation(manifest, {
        piCommand: { command: process.execPath, leadingArgs: [fakePi] },
        environment: {
          EVIDENCE_MODE: "uncommitted-only",
          ...(mode === "injected" ? { ...overrides, GIT_INDEX_FILE: index, FAKE_FAILURE: "1" } : {}),
        },
      });
      assert.equal(result.status, mode === "injected" ? "child_failed" : "passed");
      assert.equal(result.verification[0].status, "passed");
      assert.deepEqual(result.git.changedFiles, ["README.md", "staged.txt"]);
      assert.match(result.git.status, /^A  staged\.txt$/m);
    } finally {
      process.env = previous;
      assert.deepEqual(await snapshot(), before);
    }
  });
}

test("Git evidence capture failures produce a runner error instead of an empty diff", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-capture-failure-"));
  const repository = join(directory, "source");
  await initializeRepository(repository);
  const fakePi = join(directory, "fake-pi.mjs");
  await writeFakePi(fakePi);
  const manifest = validManifest(repository, join(directory, "eval-output"));
  manifest.profiles = [manifest.profiles[0]];
  manifest.scenarios[0].artifacts = [];
  manifest.scenarios[0].verify = [];

  const { results: [result] } = await runEvaluation(manifest, {
    piCommand: { command: process.execPath, leadingArgs: [fakePi] },
    environment: { EVIDENCE_MODE: "capture-failure" },
  });

  assert.equal(result.status, "runner_error");
  assert.match(result.error, /cannot capture Git status/);
  assert.match(
    await readFile(join(manifest.outputDirectory, result.paths.stderr), "utf8"),
    /cannot capture Git status/,
  );
  assert.equal(result.git.diffPath, "");
  assert.equal(result.git.commitsPath, "");
  await assert.rejects(access(join(manifest.outputDirectory, "runs", "narrow-change", "control", "diff.patch")));
  const canonical = JSON.parse(await readFile(join(manifest.outputDirectory, "results.json"), "utf8"));
  assert.equal(
    canonical.runs[0].retainedArtifacts.some(({ path }) => path.endsWith("diff.patch") || path.endsWith("commits.txt")),
    false,
  );
  assert.doesNotMatch(
    await readFile(join(manifest.outputDirectory, "report.html"), "utf8"),
    /diff\.patch|commits\.txt/,
  );
});

test("reused defaults and competing explicit writers retain independent evidence", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-ownership-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previous = process.env.HOME;
  process.env.HOME = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  });
  const repository = join(directory, "source");
  await initializeRepository(repository);
  const fakePi = join(directory, "fake-pi.mjs");
  await writeFakePi(fakePi);
  const dependencies = { piCommand: { command: process.execPath, leadingArgs: [fakePi] } };
  const manifest = parseManifest(validManifest(repository));
  manifest.profiles = [manifest.profiles[0]];
  const first = await runEvaluation(manifest, dependencies);
  const second = await runEvaluation(manifest, dependencies);
  const root = join(directory, ".pi", "agent", "evals", manifest.id);
  assert.deepEqual((await readdir(root)).map(name => join(root, name)).sort(),
    [first.outputDirectory, second.outputDirectory].sort());
  assert.notEqual(first.outputDirectory, second.outputDirectory);

  const explicit = { ...manifest, outputDirectory: join(directory, "nested", "output") };
  const race = await Promise.allSettled([
    runEvaluation(explicit, dependencies),
    runEvaluation(explicit, dependencies),
  ]);
  assert.deepEqual(race.map(item => item.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(race.find(item => item.status === "rejected").reason.code, "EEXIST");
  const winner = race.find(item => item.status === "fulfilled").value;
  assert.equal(winner.outputDirectory, explicit.outputDirectory);
  const before = await readFile(join(explicit.outputDirectory, "results.json"));
  await assert.rejects(runEvaluation(explicit, dependencies), { code: "EEXIST" });
  assert.deepEqual(await readFile(join(explicit.outputDirectory, "results.json")), before);

  for (const { outputDirectory } of [first, second, winner]) {
    const read = path => readFile(join(outputDirectory, path), "utf8");
    assert.equal(JSON.parse(await read("manifest.json")).outputDirectory, outputDirectory);
    const [run] = JSON.parse(await read("results.json")).runs;
    assert.equal(run.status, "passed");
    assert.equal(run.telemetry.sessions.length, 1);
    assert.equal(run.telemetry.tokens.total, 20);
    assert.equal(run.telemetry.cost.total, 0.2);
    const artifact = run.retainedArtifacts.find(ref => ref.kind === "artifact");
    assert.equal(await read(artifact.path), "artifact\n");
    const sessions = run.retainedArtifacts.find(ref => ref.kind === "sessions");
    assert.deepEqual(await readdir(join(outputDirectory, sessions.path)), ["session.jsonl"]);
    for (const reference of run.retainedArtifacts) await access(join(outputDirectory, reference.path));
  }
});

for (const mode of ["success", "partial setup", "result write"]) {
  test(`private Pi state stays outside evidence and is removed after ${mode}`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "pac-eval-private-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const repository = join(directory, "source");
    await initializeRepository(repository);
    const fakePi = join(directory, "fake-pi.mjs");
    await writeFakePi(fakePi);
    const agentDirectory = join(directory, "original");
    await mkdir(agentDirectory);
    const files = ["auth.json", "models.json", "models-store.json"];
    for (const file of files) {
      const path = join(agentDirectory, file);
      if (mode === "partial setup" && file === "models.json") await mkdir(path);
      else await writeFile(path, "fake-" + file);
    }
    const manifest = validManifest(repository, join(directory, "output"));
    manifest.profiles = [manifest.profiles[0]];
    const run = join(manifest.outputDirectory, "runs", "narrow-change", "control");

    const scratch = join(directory, "scratch");
    await mkdir(scratch);
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = scratch;
    t.after(() => {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    });
    const evaluation = runEvaluation(manifest, {
      agentDirectory,
      environment: mode === "result write" ? { FAIL_RESULT_WRITE: "1" } : {},
      piCommand: { command: process.execPath, leadingArgs: [fakePi] },
    });
    if (mode === "partial setup") await assert.rejects(evaluation, /models\.json/);
    else {
      if (mode === "result write") await assert.rejects(evaluation, { code: "EISDIR", path: join(run, "result.json") });
      else assert.equal((await evaluation).results[0].status, "passed");
      const stdout = await readFile(join(run, "stdout.log"), "utf8");
      const child = JSON.parse(stdout.split("fake pi stdout ")[1]);
      assert.deepEqual(child.copied, files);
      assert.equal(child.privateMode, 0);
      for (const path of [child.home, child.agentDirectory]) {
        assert.ok(path.startsWith(scratch + "/"), path);
        await assert.rejects(access(path), { code: "ENOENT" });
      }
    }
    assert.deepEqual(await readdir(scratch), []);
    for (const file of files) {
      const path = join(agentDirectory, file);
      if (mode === "partial setup" && file === "models.json") assert.ok((await stat(path)).isDirectory());
      else assert.equal(await readFile(path, "utf8"), "fake-" + file);
    }
  });
}

test("execution isolates the checkout, verifies externally, and retains normalized evidence", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-run-"));
  const repository = join(directory, "source");
  const baseSha = await initializeRepository(repository);
  const fakePi = join(directory, "fake-pi.mjs");
  await writeFakePi(fakePi);
  const agentDirectory = join(directory, ".pi", "agent");
  await mkdir(agentDirectory, { recursive: true });
  await writeFile(join(agentDirectory, "auth.json"), "{}\n");
  const manifest = validManifest(repository, join(directory, "eval-output"));
  manifest.profiles = [manifest.profiles[0]];
  manifest.scenarios[0].verify = [{
    command: process.execPath,
    args: ["-e", "require('node:fs').accessSync('implementation.txt')"],
    timeoutMs: 1000,
  }];

  const accounts = openCodexAccounts(agentDirectory);
  const slot = accounts.createSlot("Work");
  const claim = { "https://api.openai.com/auth": { chatgpt_account_id: "work" } };
  const token = `synthetic.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.test`;
  await writeFile(join(agentDirectory, "codex-accounts", `${slot}.json`), JSON.stringify({
    "openai-codex": { type: "oauth", accountId: "work", access: token, refresh: "synthetic", expires: Date.now() + 3600000 },
  }), { mode: 0o600 });
  await accounts.setDefault(null, accounts.identity(slot));
  await accounts.setDefault(repository, accounts.identity(slot));
  const dependencies = {
    piCommand: { command: process.execPath, leadingArgs: [fakePi] },
    agentDirectory, environment: { MYPAC_MANAGED_CODEX: "1" },
  };
  await assert.rejects(runEvaluation(manifest, dependencies), /repository.*Codex/i);
  await assert.rejects(access(manifest.outputDirectory), { code: "ENOENT" });
  const linked = join(directory, "linked");
  await execFileAsync("git", ["worktree", "add", "--detach", linked], { cwd: repository });
  for (const key of ["HOME", "PI_CODING_AGENT_DIR"]) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  process.env.HOME = directory;
  const defaults = { piCommand: dependencies.piCommand, environment: dependencies.environment };
  const linkedManifest = { ...manifest, repository: { ...manifest.repository, path: linked } };
  for (const profile of [undefined, agentDirectory, relative(process.cwd(), agentDirectory), "~/.pi/agent"]) {
    if (profile === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = profile;
    await assert.rejects(runEvaluation(linkedManifest, defaults), /repository.*Codex/i, String(profile));
    await assert.rejects(access(manifest.outputDirectory), { code: "ENOENT" });
  }
  await accounts.setDefault(repository, null);
  accounts.close();
  const { results } = await runEvaluation(manifest, defaults);
  const result = results[0];

  assert.equal(result.status, "passed");
  assert.equal(result.piVersion, "1.12.0");
  assert.equal(PINNED_PI_VERSION, "1.12.0");
  assert.equal(result.repository.baseSha, baseSha);
  assert.deepEqual(result.executionPolicy, {
    tools: ["read", "edit", "write", "grep", "find", "ls"],
    packageResources: {},
  });
  assert.deepEqual(result.actualConfiguration, {
    provider: "openai-codex",
    model: "gpt-5.4",
    thinking: "medium",
  });
  assert.equal(result.configurationMatched, true);
  assert.deepEqual(result.telemetry.actualConfiguration, result.actualConfiguration);
  assert.equal(result.telemetry.messages, 2);
  assert.equal(result.telemetry.assistantTurns, 1);
  assert.deepEqual(result.telemetry.tokens, { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, total: 20 });
  assert.deepEqual(result.telemetry.cost, { reported: 0.2, estimated: null, unknown: null, total: 0.2, currency: "USD" });
  assert.deepEqual(result.telemetry.context, { samples: [15], initial: 15, peak: 15, final: 15, max: 100 });
  assert.deepEqual(result.git.changedFiles, ["implementation.txt", "result.txt"]);
  assert.match(await readFile(join(manifest.outputDirectory, result.git.diffPath), "utf8"), /changed/);
  assert.equal(result.verification[0].status, "passed");
  const stdout = await readFile(join(manifest.outputDirectory, result.paths.stdout), "utf8");
  assert.match(stdout, /fake pi stdout/);
  assert.match(stdout, /"copied":\["auth.json"\]/);
  assert.match(stdout, /"managed":false/);
  assert.doesNotMatch(stdout, new RegExp(`"home":"${process.env.HOME}"`));
  assert.match(await readFile(join(manifest.outputDirectory, result.paths.stderr), "utf8"), /fake pi stderr/);
  assert.equal(await readFile(join(manifest.outputDirectory, result.artifacts[0]), "utf8"), "artifact\n");
  const canonicalPath = join(manifest.outputDirectory, "results.json");
  const reportPath = join(manifest.outputDirectory, "report.html");
  const canonical = JSON.parse(await readFile(canonicalPath, "utf8"));
  assert.equal(canonical.schemaVersion, 1);
  assert.deepEqual(canonical.matrix.runs, [{ scenarioId: "narrow-change", profileId: "control" }]);
  assert.equal(canonical.runs[0].status, "passed");
  assert.equal(canonical.runs[0].telemetry.sessions[0].cwd, ".");
  for (const reference of canonical.runs[0].retainedArtifacts) {
    await access(join(manifest.outputDirectory, reference.path));
  }
  assert.match(await readFile(reportPath, "utf8"), /narrow-change/);

  const regeneratedPath = join(manifest.outputDirectory, "report-regenerated.html");
  await execFileAsync(process.execPath, [
    "--experimental-strip-types", "scripts/pac-eval.ts", "--report", canonicalPath, regeneratedPath,
  ], { cwd: process.cwd() });
  assert.equal(await readFile(regeneratedPath, "utf8"), await readFile(reportPath, "utf8"));
  await assert.rejects(access(join(repository, "implementation.txt")));
  const retainedRunDirectory = join(manifest.outputDirectory, "runs", "narrow-change", "control");
  await assert.rejects(access(join(retainedRunDirectory, "repository")));
  await assert.rejects(access(join(retainedRunDirectory, "home")));
  await assert.rejects(access(join(retainedRunDirectory, "agent-config")));
});

test("process-group signal failures become bounded runner errors with partial output", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pac-eval-signal-failure-"));
  const repository = join(directory, "source");
  await initializeRepository(repository);
  const fakePi = join(directory, "fake-pi.mjs");
  await writeFakePi(fakePi);
  const manifest = validManifest(repository, join(directory, "eval-output"));
  manifest.profiles = [manifest.profiles[0]];
  manifest.scenarios[0].timeoutMs = 500;
  manifest.scenarios[0].verify = [];
  let processGroupId;
  const started = Date.now();

  try {
    const { results: [result] } = await runEvaluation(manifest, {
      piCommand: { command: process.execPath, leadingArgs: [fakePi] },
      environment: { FAKE_TIMEOUT: "1" },
      processKill(pid) {
        processGroupId = pid;
        throw Object.assign(new Error("synthetic permission failure"), { code: "EPERM" });
      },
    });

    assert.equal(result.status, "runner_error");
    assert.equal(result.child.timedOut, true);
    assert.match(result.error, /Cannot signal child process group with SIGTERM: synthetic permission failure/);
    assert.match(await readFile(join(manifest.outputDirectory, result.paths.stdout), "utf8"), /fake pi stdout/);
    assert.match(await readFile(join(manifest.outputDirectory, result.paths.stderr), "utf8"), /fake pi stderr/);
    assert.ok(Date.now() - started < 1_500, "signal failure did not resolve within the timeout bound");
  } finally {
    if (processGroupId !== undefined) {
      try {
        process.kill(processGroupId, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  }
});

test("failed, timed-out, mismatched, and verification-failed children retain normalized results", async () => {
  const cases = [
    { name: "failure", environment: { FAKE_FAILURE: "1" }, expected: "child_failed" },
    { name: "timeout", environment: { FAKE_TIMEOUT: "1" }, expected: "timed_out", timeoutMs: 500 },
    { name: "mismatch", environment: { FAKE_MISMATCH: "1" }, expected: "configuration_mismatch" },
    { name: "verification", expected: "verification_failed", verificationFails: true },
  ];

  for (const fixture of cases) {
    const directory = await mkdtemp(join(tmpdir(), `pac-eval-${fixture.name}-`));
    const repository = join(directory, "source");
    await initializeRepository(repository);
    const fakePi = join(directory, "fake-pi.mjs");
    await writeFakePi(fakePi);
    const manifest = validManifest(repository, join(directory, "eval-output"));
    manifest.profiles = [manifest.profiles[0]];
    manifest.scenarios[0].timeoutMs = fixture.timeoutMs ?? 1000;
    manifest.scenarios[0].verify = fixture.verificationFails
      ? [{ command: process.execPath, args: ["-e", "process.exit(3)"], timeoutMs: 1000 }]
      : [];

    const timeoutReady = fixture.name === "timeout" ? join(directory, "timeout-ready") : undefined;
    const readyWatcher = timeoutReady ? watch(directory) : undefined;
    const evaluation = runEvaluation(manifest, {
      piCommand: { command: process.execPath, leadingArgs: [fakePi] },
      environment: { ...fixture.environment, FAKE_TIMEOUT_READY: timeoutReady },
    });
    if (timeoutReady && readyWatcher) {
      for await (const _event of readyWatcher) {
        try {
          await access(timeoutReady);
          break;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      await readyWatcher.return();
    }
    const { results: [result] } = await evaluation;

    assert.equal(result.status, fixture.expected, fixture.name);
    assert.equal(JSON.parse(await readFile(join(manifest.outputDirectory, result.paths.result), "utf8")).status, fixture.expected);
    assert.equal(result.telemetry.messages, 2, `${fixture.name} should retain partial session telemetry`);
    assert.deepEqual(result.telemetry.actualConfiguration, {
      provider: "openai-codex",
      model: fixture.name === "mismatch" ? "different-model" : "gpt-5.4",
      thinking: "medium",
    });
    assert.equal(typeof await readFile(join(manifest.outputDirectory, result.paths.stdout), "utf8"), "string");
    if (result.artifacts[0]) {
      assert.equal(await readFile(join(manifest.outputDirectory, result.artifacts[0]), "utf8"), "artifact\n");
    }
  }
});
