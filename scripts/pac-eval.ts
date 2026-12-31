#!/usr/bin/env -S node --experimental-strip-types
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCanonicalEvaluationResult,
  regenerateEvaluationReport,
  writeEvaluationOutputs,
} from "../lib/pac-eval-results.ts";
import { getAgentDir, loadSkills, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { assertEvaluationAllowed } from "../lib/codex-accounts.ts";
import { parsePiSessionLines } from "../lib/pi-session-telemetry.ts";

const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const BUILT_IN_TOOLS = new Set(["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"]);
const DEFAULT_TOOLS = ["read", "edit", "write", "grep", "find", "ls"];
// Timeout completion waits this long for graceful process-group shutdown before forced termination.
const PROCESS_TIMEOUT_GRACE_MS = 250;
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

type JsonObject = Record<string, unknown>;

export interface PackageResources {
  prompts?: string[];
  skills?: string[];
  extensions?: string[];
}

export interface PackageConfig {
  path: string;
  ref: string;
  resources?: PackageResources;
}

export interface EvalProfile {
  id: string;
  model: string;
  thinking: string;
  workflow?: string;
  execution?: { tools: string[] };
  package?: PackageConfig;
}

export interface VerificationCommand {
  command: string;
  args?: string[];
  timeoutMs?: number;
}

export interface EvalScenario {
  id: string;
  prompt: string;
  timeoutMs?: number;
  verify?: VerificationCommand[];
  artifacts?: string[];
}

export interface EvalManifest {
  version: 1;
  id: string;
  outputDirectory?: string;
  repository: { path: string; ref: string };
  profiles: EvalProfile[];
  scenarios: EvalScenario[];
}

export interface MatrixRun {
  scenario: EvalScenario;
  profile: EvalProfile;
}

export interface PiInvocation {
  command: string;
  args: string[];
}

export interface ProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
}

type ProcessKill = (pid: number, signal: NodeJS.Signals) => boolean;

class ProcessSignalError extends Error {
  readonly result: ProcessResult;

  constructor(message: string, result: ProcessResult) {
    super(message);
    this.name = "ProcessSignalError";
    this.result = result;
  }
}

export interface RunSessionTelemetry {
  sessions: Array<{ file: string; id: string | null; startedAt: string | null; cwd: string | null }>;
  messages: number | null;
  assistantTurns: number | null;
  assistantFailure?: "error" | "aborted";
  tokens: { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; total: number | null };
  cost: { reported: number | null; estimated: number | null; unknown?: number | null; total: number | null; currency: "USD" };
  context: { samples: number[]; initial: number | null; peak: number | null; final: number | null; max: number | null };
  modelsUsed: string[];
  thinkingLevelsUsed: string[];
  actualConfiguration: { provider: string | null; model: string | null; thinking: string | null };
  malformedLines: number;
}

export interface RunResult {
  schemaVersion: 1;
  evaluationId: string;
  scenarioId: string;
  profileId: string;
  status: "passed" | "missing_execution" | "execution_failed" | "child_failed" | "timed_out" | "configuration_mismatch" | "verification_failed" | "runner_error";
  piVersion: string;
  requestedConfiguration: { model: string; thinking: string };
  executionPolicy: { tools: string[]; packageResources: PackageResources };
  package: { source: string; ref: string; sha: string } | null;
  actualConfiguration: { provider: string; model: string; thinking: string } | null;
  configurationMatched: boolean;
  telemetry: RunSessionTelemetry;
  repository: { source: string; ref: string; baseSha: string };
  child: Omit<ProcessResult, "stdout" | "stderr">;
  verification: Array<{ command: string[]; status: "passed" | "failed" | "timed_out"; exitCode: number | null; durationMs: number }>;
  git: {
    status: string;
    changedFiles: string[];
    commits: Array<{ sha: string; subject: string }>;
    diffPath: string;
    commitsPath: string;
  };
  artifacts: string[];
  paths: { stdout: string; stderr: string; sessionDirectory: string; result: string };
  startedAt: string;
  finishedAt: string;
  error?: string;
}

export interface EvaluationDependencies {
  piCommand?: { command: string; leadingArgs?: string[] };
  environment?: NodeJS.ProcessEnv;
  agentDirectory?: string;
  processKill?: ProcessKill;
}

function object(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as JsonObject;
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${path} must be a non-empty string`);
  return value;
}

function id(value: unknown, path: string): string {
  const parsed = string(value, path);
  if (!ID_PATTERN.test(parsed)) throw new Error(`${path} must match ${ID_PATTERN}`);
  return parsed;
}

function optionalTimeout(value: unknown, path: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) <= 0) throw new Error(`${path} must be a positive integer`);
  return value as number;
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value.map((item, index) => string(item, `${path}[${index}]`));
}

function safeRelativePaths(value: unknown, path: string): string[] {
  return stringArray(value, path).map((item, index) => {
    if (isAbsolute(item) || item.split(/[\\/]/).includes("..")) {
      throw new Error(`${path}[${index}] must stay inside the resolved package`);
    }
    return item;
  });
}

function packageResources(value: unknown, path: string): PackageResources {
  const parsed = object(value, path);
  return {
    prompts: parsed.prompts === undefined ? undefined : safeRelativePaths(parsed.prompts, `${path}.prompts`),
    skills: parsed.skills === undefined ? undefined : safeRelativePaths(parsed.skills, `${path}.skills`),
    extensions: parsed.extensions === undefined ? undefined : safeRelativePaths(parsed.extensions, `${path}.extensions`),
  };
}

function packageConfig(value: unknown, path: string): PackageConfig {
  const parsed = object(value, path);
  return {
    path: string(parsed.path, `${path}.path`),
    ref: string(parsed.ref, `${path}.ref`),
    resources: parsed.resources === undefined ? undefined : packageResources(parsed.resources, `${path}.resources`),
  };
}

function executionPolicy(value: unknown, path: string): { tools: string[] } {
  const parsed = object(value, path);
  const tools = stringArray(parsed.tools, `${path}.tools`);
  if (tools.length === 0) throw new Error(`${path}.tools must not be empty`);
  for (const tool of tools) {
    if (!BUILT_IN_TOOLS.has(tool)) throw new Error(`${path}.tools contains unsupported built-in tool ${tool}`);
  }
  if (new Set(tools).size !== tools.length) throw new Error(`${path}.tools must not contain duplicates`);
  return { tools };
}

function profile(value: unknown, index: number): EvalProfile {
  const path = `profiles[${index}]`;
  const parsed = object(value, path);
  const thinking = string(parsed.thinking, `${path}.thinking`);
  if (!THINKING_LEVELS.has(thinking)) throw new Error(`${path}.thinking is not supported by pinned Pi`);
  return {
    id: id(parsed.id, `${path}.id`),
    model: (() => {
      const model = string(parsed.model, `${path}.model`);
      if (!model.includes("/")) throw new Error(`${path}.model must use the exact provider/model form`);
      return model;
    })(),
    thinking,
    workflow: parsed.workflow === undefined ? undefined : string(parsed.workflow, `${path}.workflow`),
    execution: parsed.execution === undefined ? undefined : executionPolicy(parsed.execution, `${path}.execution`),
    package: parsed.package === undefined ? undefined : packageConfig(parsed.package, `${path}.package`),
  };
}

function verification(value: unknown, path: string): VerificationCommand {
  const parsed = object(value, path);
  return {
    command: string(parsed.command, `${path}.command`),
    args: parsed.args === undefined ? undefined : stringArray(parsed.args, `${path}.args`),
    timeoutMs: optionalTimeout(parsed.timeoutMs, `${path}.timeoutMs`),
  };
}

function scenario(value: unknown, index: number): EvalScenario {
  const path = `scenarios[${index}]`;
  const parsed = object(value, path);
  return {
    id: id(parsed.id, `${path}.id`),
    prompt: string(parsed.prompt, `${path}.prompt`),
    timeoutMs: optionalTimeout(parsed.timeoutMs, `${path}.timeoutMs`),
    verify: parsed.verify === undefined
      ? undefined
      : (Array.isArray(parsed.verify) ? parsed.verify : (() => { throw new Error(`${path}.verify must be an array`); })())
          .map((item, commandIndex) => verification(item, `${path}.verify[${commandIndex}]`)),
    artifacts: parsed.artifacts === undefined ? undefined : stringArray(parsed.artifacts, `${path}.artifacts`).map((artifact, artifactIndex) => {
      if (isAbsolute(artifact) || artifact.split(/[\\/]/).includes("..")) {
        throw new Error(`${path}.artifacts[${artifactIndex}] must stay inside the disposable repository`);
      }
      return artifact;
    }),
  };
}

function assertUnique(items: { id: string }[], path: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) throw new Error(`${path} contains duplicate id ${item.id}`);
    seen.add(item.id);
  }
}

export function parseManifest(value: unknown, manifestDirectory = process.cwd()): EvalManifest {
  const parsed = object(value, "manifest");
  if (parsed.version !== 1) throw new Error("manifest.version must be 1");
  const evaluationId = id(parsed.id, "manifest.id");
  const repository = object(parsed.repository, "manifest.repository");
  if (!Array.isArray(parsed.profiles) || parsed.profiles.length === 0) throw new Error("manifest.profiles must be a non-empty array");
  if (!Array.isArray(parsed.scenarios) || parsed.scenarios.length === 0) throw new Error("manifest.scenarios must be a non-empty array");

  const profiles = parsed.profiles.map(profile);
  const scenarios = parsed.scenarios.map(scenario);
  assertUnique(profiles, "manifest.profiles");
  assertUnique(scenarios, "manifest.scenarios");

  const repositoryPath = resolve(manifestDirectory, string(repository.path, "manifest.repository.path"));
  const outputDirectory = parsed.outputDirectory === undefined
    ? undefined
    : resolve(manifestDirectory, string(parsed.outputDirectory, "manifest.outputDirectory"));

  return {
    version: 1,
    id: evaluationId,
    outputDirectory,
    repository: { path: repositoryPath, ref: string(repository.ref, "manifest.repository.ref") },
    profiles: profiles.map((item) => item.package
      ? { ...item, package: { ...item.package, path: resolve(manifestDirectory, item.package.path) } }
      : item),
    scenarios,
  };
}

export function expandMatrix(manifest: EvalManifest): MatrixRun[] {
  return manifest.scenarios.flatMap((scenarioItem) =>
    manifest.profiles.map((profileItem) => ({ scenario: scenarioItem, profile: profileItem })),
  );
}

function defaultOutputRoot(manifest: EvalManifest): string {
  return resolve(homedir(), ".pi", "agent", "evals", manifest.id);
}

export function previewManifest(manifest: EvalManifest) {
  const runs = expandMatrix(manifest);
  return {
    evaluationId: manifest.id,
    scenarios: manifest.scenarios.map(({ id }) => id),
    profiles: manifest.profiles.map(({ id }) => id),
    totalRuns: runs.length,
    runs: runs.map(({ scenario, profile }) => ({
      scenarioId: scenario.id,
      profileId: profile.id,
      model: profile.model,
      thinking: profile.thinking,
      tools: profile.execution?.tools ?? DEFAULT_TOOLS,
      packageResources: profile.package?.resources ?? {},
    })),
    outputDirectory: manifest.outputDirectory ?? join(defaultOutputRoot(manifest), "run-XXXXXX"),
  };
}

const PINNED_PI_PACKAGE_URL = new URL("../node_modules/@earendil-works/pi-coding-agent/package.json", import.meta.url);
const PINNED_PI_CLI = fileURLToPath(new URL("./dist/bundle/cli.js", PINNED_PI_PACKAGE_URL));
export const PINNED_PI_VERSION = (JSON.parse(readFileSync(PINNED_PI_PACKAGE_URL, "utf8")) as { version: string }).version;
export function buildPiInvocation(
  profile: EvalProfile,
  sessionDirectory: string,
  prompt: string,
  packageDirectory?: string,
): PiInvocation {
  const args = [
    PINNED_PI_CLI,
    "--mode", "json",
    "--model", profile.model,
    "--thinking", profile.thinking,
    "--session-dir", sessionDirectory,
    "--tools", (profile.execution?.tools ?? DEFAULT_TOOLS).join(","),
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
  ];
  if (packageDirectory) {
    const resources = profile.package?.resources;
    for (const path of resources?.skills ?? []) args.push("--skill", join(packageDirectory, path));
    for (const path of resources?.prompts ?? []) args.push("--prompt-template", join(packageDirectory, path));
    for (const path of resources?.extensions ?? []) args.push("--extension", join(packageDirectory, path));
  }
  args.push("--approve", "--", profile.workflow ? `${profile.workflow} ${prompt}` : prompt);
  return { command: process.execPath, args };
}

// git rev-parse --local-env-vars, plus the indexed config entries paired with GIT_CONFIG_COUNT.
function withoutGitOverrides(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...environment };
  for (const name of [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_OBJECT_DIRECTORY",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_GRAFT_FILE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_PREFIX",
    "GIT_SHALLOW_FILE",
    "GIT_COMMON_DIR",
  ]) {
    delete env[name];
  }
  for (const name of Object.keys(env)) {
    if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name)) delete env[name];
  }
  return env;
}

export function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; processKill?: ProcessKill },
): Promise<ProcessResult> {
  return new Promise((resolveProcess, rejectProcess) => {
    const started = Date.now();
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let escalationTimer: NodeJS.Timeout | undefined;
    let exitResult: { exitCode: number | null; signal: NodeJS.Signals | null } | undefined;
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: withoutGitOverrides(options.env),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const killProcessGroup = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        (options.processKill ?? process.kill)(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true;
      try {
        killProcessGroup("SIGTERM");
      } catch (error) {
        failSignal(error, "SIGTERM");
        return;
      }
      escalationTimer = setTimeout(() => {
        try {
          killProcessGroup("SIGKILL");
        } catch (error) {
          failSignal(error, "SIGKILL");
          return;
        }
        finish(exitResult?.exitCode ?? null, exitResult?.signal ?? "SIGKILL");
      }, PROCESS_TIMEOUT_GRACE_MS);
    }, options.timeoutMs);
    const clearTimers = () => {
      if (timer) clearTimeout(timer);
      if (escalationTimer) clearTimeout(escalationTimer);
    };
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (spawnError) stderr += `${spawnError.message}\n`;
      resolveProcess({ exitCode, signal, timedOut, stdout, stderr, durationMs: Date.now() - started });
    };
    const failSignal = (caught: unknown, signal: NodeJS.Signals) => {
      if (settled) return;
      settled = true;
      clearTimers();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      const reason = caught instanceof Error ? caught.message : String(caught);
      rejectProcess(new ProcessSignalError(
        `Cannot signal child process group with ${signal}: ${reason}`,
        {
          exitCode: exitResult?.exitCode ?? null,
          signal: exitResult?.signal ?? null,
          timedOut,
          stdout,
          stderr,
          durationMs: Date.now() - started,
        },
      ));
    };
    child.on("error", (error) => finish(null, null, error));
    child.on("exit", (exitCode, signal) => {
      exitResult = { exitCode, signal };
    });
    child.on("close", (exitCode, signal) => {
      if (!timedOut) finish(exitCode, signal);
    });
  });
}

async function git(cwd: string, args: string[]): Promise<ProcessResult> {
  return runProcess("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
}

async function requireGitOutput(cwd: string, args: string[], description: string): Promise<string> {
  const result = await git(cwd, args);
  if (result.exitCode !== 0) throw new Error(`${description}: ${result.stderr.trim() || result.stdout.trim()}`);
  return result.stdout;
}

async function requireGit(cwd: string, args: string[], description: string): Promise<string> {
  return (await requireGitOutput(cwd, args, description)).trim();
}

function safeChildEnvironment(
  homeDirectory: string,
  agentDirectory: string,
  overrides?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env = { ...process.env, ...overrides };
  for (const name of [
    "MYPAC_MANAGED_CODEX",
    "GH_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_TOKEN",
    "GITLAB_TOKEN",
    "NPM_TOKEN",
    "NODE_AUTH_TOKEN",
    "SSH_AUTH_SOCK",
    "SSH_ASKPASS",
    "GIT_ASKPASS",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
  ]) {
    delete env[name];
  }
  return {
    ...env,
    HOME: homeDirectory,
    XDG_CACHE_HOME: join(homeDirectory, ".cache"),
    XDG_CONFIG_HOME: join(homeDirectory, ".config"),
    XDG_DATA_HOME: join(homeDirectory, ".local", "share"),
    NPM_CONFIG_USERCONFIG: join(homeDirectory, ".npmrc"),
    PI_CODING_AGENT_DIR: agentDirectory,
    CI: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    PI_SKIP_VERSION_CHECK: "1",
  };
}

async function prepareIsolatedUserState(
  privateDirectory: string,
  sourceAgentDirectory: string,
): Promise<{ homeDirectory: string; agentDirectory: string }> {
  const homeDirectory = join(privateDirectory, "home");
  const agentDirectory = join(privateDirectory, "agent-config");
  await mkdir(agentDirectory, { recursive: true });
  await mkdir(homeDirectory, { recursive: true });
  await writeFile(join(homeDirectory, ".npmrc"), "");
  for (const file of ["auth.json", "models.json", "models-store.json"]) {
    try {
      await copyFile(join(sourceAgentDirectory, file), join(agentDirectory, file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return { homeDirectory, agentDirectory };
}

async function cloneAt(source: string, sha: string, destination: string): Promise<void> {
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  const clone = await git(parent, ["clone", "--quiet", "--no-hardlinks", "--no-checkout", source, destination]);
  if (clone.exitCode !== 0) throw new Error(`git clone failed: ${clone.stderr.trim()}`);
  await requireGit(destination, ["checkout", "--quiet", "--detach", sha], "git checkout failed");
  await requireGit(destination, ["config", "user.name", "Pi Evaluation"], "cannot set disposable Git identity");
  await requireGit(destination, ["config", "user.email", "pi-evaluation@localhost"], "cannot set disposable Git identity");
  const remotes = await requireGit(destination, ["remote"], "git remote failed");
  for (const remote of remotes.split("\n").filter(Boolean)) {
    await requireGit(destination, ["remote", "remove", remote], `cannot remove git remote ${remote}`);
  }
}

async function findFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  }
  try { await walk(directory); } catch { return []; }
  return files;
}

export async function collectRunSessionTelemetry(sessionDirectory: string): Promise<RunSessionTelemetry> {
  const paths = (await findFiles(sessionDirectory)).filter((path) => path.endsWith(".jsonl")).sort();
  const sessions = (await Promise.all(paths.map(async (path) => {
    try { return parsePiSessionLines(await readFile(path, "utf8"), path); }
    catch { return null; }
  }))).filter((session) => session !== null);
  const hasSessions = sessions.length > 0;
  const assistantFailure = sessions.find(session => session.assistantFailure)?.assistantFailure;
  const available = (key: keyof (typeof sessions)[number]["availability"]) => sessions.some((session) => session.availability[key]);
  const sum = (select: (session: (typeof sessions)[number]) => number) => sessions.reduce((total, session) => total + select(session), 0);
  const contextSamples = sessions.flatMap((session) => session.contextTokenSamples);
  const modelsUsed = [...new Set(sessions.flatMap((session) => [...session.modelsUsed]))].sort();
  const thinkingLevelsUsed = [...new Set(sessions.flatMap((session) => [...session.thinkingLevelsUsed]))].sort();
  const actualConfiguration = sessions.reduce<RunSessionTelemetry["actualConfiguration"]>(
    (actual, session) => ({
      provider: session.actualConfiguration.provider ?? actual.provider,
      model: session.actualConfiguration.model ?? actual.model,
      thinking: session.actualConfiguration.thinking ?? actual.thinking,
    }),
    { provider: null, model: null, thinking: null },
  );
  const reportedAvailable = available("reportedCost");
  const estimatedAvailable = available("estimatedCost");
  const unknownAvailable = available("unknownCost");
  const reportedCost = sum((session) => session.reportedCost);
  const estimatedCost = sum((session) => session.estimatedCost);

  return {
    sessions: sessions.map((session) => ({
      file: relative(sessionDirectory, session.filePath),
      id: session.sessionId,
      startedAt: session.startedAt?.toISOString() ?? null,
      cwd: session.cwd,
    })),
    messages: hasSessions ? sum((session) => session.messages) : null,
    ...(assistantFailure && { assistantFailure }),
    assistantTurns: hasSessions ? sum((session) => session.assistantTurns) : null,
    tokens: {
      input: available("inputTokens") ? sum((session) => session.inputTokens) : null,
      output: available("outputTokens") ? sum((session) => session.outputTokens) : null,
      cacheRead: available("cacheReadTokens") ? sum((session) => session.cacheReadTokens) : null,
      cacheWrite: available("cacheWriteTokens") ? sum((session) => session.cacheWriteTokens) : null,
      total: available("totalTokens") ? sum((session) => session.tokens) : null,
    },
    cost: {
      reported: reportedAvailable ? reportedCost : null,
      estimated: estimatedAvailable ? estimatedCost : null,
      unknown: unknownAvailable ? sum((session) => session.unknownCost) : null,
      total: reportedAvailable || estimatedAvailable || unknownAvailable ? sum((session) => session.totalCost) : null,
      currency: "USD",
    },
    context: {
      samples: contextSamples,
      initial: contextSamples.at(0) ?? null,
      peak: contextSamples.length > 0 ? Math.max(...contextSamples) : null,
      final: contextSamples.at(-1) ?? null,
      max: available("maxContext") ? Math.max(...sessions.map((session) => session.maxContextTokens)) : null,
    },
    modelsUsed,
    thinkingLevelsUsed,
    actualConfiguration,
    malformedLines: sum((session) => session.skippedLines),
  };
}

function commitSummary(log: string): Array<{ sha: string; subject: string }> {
  return log.split("\n").filter(Boolean).map((line) => {
    const separator = line.indexOf("\t");
    return separator === -1
      ? { sha: line, subject: "" }
      : { sha: line.slice(0, separator), subject: line.slice(separator + 1) };
  });
}

function inside(path: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(path));
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== "..");
}

async function validateResources(profile: EvalProfile, packageDirectory?: string): Promise<void> {
  const resources = profile.package?.resources;
  const prompts = new Set<string>();
  if (packageDirectory && resources) {
    const root = await realpath(packageDirectory);
    async function checked(path: string) {
      if (!inside(await realpath(path), root)) throw new Error(`Resource outside package: ${path}`);
      return stat(path);
    }

    for (const resource of resources.prompts ?? []) {
      const path = join(root, resource);
      const files = (await checked(path)).isDirectory()
        ? (await readdir(path)).filter(name => name.endsWith(".md")).map(name => join(path, name))
        : [path];
      if (!files.length) throw new Error(`No prompt templates in ${resource}`);
      for (const file of files) {
        if (!file.endsWith(".md") || !(await checked(file)).isFile()
          || !parseFrontmatter(await readFile(file, "utf8")).body.trim()) {
          throw new Error(`Invalid prompt template: ${file}`);
        }
        const command = `/${basename(file, ".md")}`;
        if (prompts.has(command)) throw new Error(`Duplicate prompt template: ${command}`);
        prompts.add(command);
      }
    }
    for (const resource of resources.skills ?? []) {
      const path = join(root, resource);
      await checked(path);
      const { skills } = loadSkills({ cwd: root, agentDir: root, includeDefaults: false, skillPaths: [path] });
      if (!skills.length) throw new Error(`No loadable skills in ${resource}`);
      for (const skill of skills) await checked(skill.filePath);
    }
    for (const resource of resources.extensions ?? []) {
      if (!(await checked(join(root, resource))).isFile() || !/\.[cm]?[jt]s$/.test(resource)) {
        throw new Error(`Invalid extension entrypoint: ${resource}`);
      }
    }
  }
  if (profile.workflow && !prompts.has(profile.workflow)) {
    throw new Error(`No declared prompt template for workflow ${profile.workflow}`);
  }
}

type OwnedManifest = EvalManifest & { outputDirectory: string };

type ResolvedEvaluationDependencies = EvaluationDependencies & { agentDirectory: string };

async function executeRun(
  manifest: OwnedManifest,
  matrixRun: MatrixRun,
  baseSha: string,
  packageSha: string | undefined,
  dependencies: ResolvedEvaluationDependencies,
): Promise<RunResult> {
  const temporaryRoot = resolve(tmpdir());
  if (inside(await realpath(temporaryRoot), await realpath(manifest.outputDirectory))) {
    throw new Error("Temporary directory must be outside evaluation output");
  }
  const privateDirectory = await mkdtemp(join(temporaryRoot, "pac-eval-"));
  const disposable = [privateDirectory];
  const failures: unknown[] = [];
  try {
    return await executeIsolatedRun(manifest, matrixRun, baseSha, packageSha, dependencies, privateDirectory, disposable);
  } catch (error) {
    failures.push(error);
    throw error;
  } finally {
    const cleanup = await Promise.allSettled(disposable.map(path => rm(path, { recursive: true, force: true })));
    const errors = cleanup.filter(item => item.status === "rejected").map(item => item.reason);
    if (errors.length) {
      failures.push(...errors);
      throw new AggregateError(failures, `Evaluation cleanup failed: ${failures.join("; ")}`);
    }
  }
}

async function executeIsolatedRun(
  manifest: OwnedManifest,
  matrixRun: MatrixRun,
  baseSha: string,
  packageSha: string | undefined,
  dependencies: ResolvedEvaluationDependencies,
  privateDirectory: string,
  disposable: string[],
): Promise<RunResult> {
  const { scenario, profile } = matrixRun;
  const runRelative = join("runs", scenario.id, profile.id);
  const runDirectory = join(manifest.outputDirectory, runRelative);
  const repositoryDirectory = join(runDirectory, "repository");
  const sessionDirectory = join(runDirectory, "session");
  const sourceAgentDirectory = dependencies.agentDirectory;
  assertEvaluationAllowed(sourceAgentDirectory, manifest.repository.path);
  const { homeDirectory, agentDirectory } = await prepareIsolatedUserState(privateDirectory, sourceAgentDirectory);
  const childEnvironment = safeChildEnvironment(homeDirectory, agentDirectory, dependencies.environment);
  const startedAt = new Date().toISOString();
  await mkdir(runDirectory, { recursive: true });

  let child: ProcessResult = { exitCode: null, signal: null, timedOut: false, stdout: "", stderr: "", durationMs: 0 };
  let error: string | undefined;
  let packageDirectory: string | undefined;
  let verification: RunResult["verification"] = [];
  let gitStatus = "";
  let changedFiles: string[] = [];
  let diff = "";
  let commits = "";
  let diffPath = "";
  let commitsPath = "";
  let artifacts: string[] = [];

  try {
    disposable.push(repositoryDirectory);
    await cloneAt(manifest.repository.path, baseSha, repositoryDirectory);
    if (profile.package && packageSha) {
      packageDirectory = join(runDirectory, "package");
      disposable.push(packageDirectory);
      await cloneAt(profile.package.path, packageSha, packageDirectory);
    }
    await validateResources(profile, packageDirectory);
    await mkdir(sessionDirectory, { recursive: true });
    const invocation = buildPiInvocation(profile, sessionDirectory, scenario.prompt, packageDirectory);
    const command = dependencies.piCommand
      ? { command: dependencies.piCommand.command, args: [...dependencies.piCommand.leadingArgs ?? [], ...invocation.args.slice(1)] }
      : invocation;
    try {
      child = await runProcess(command.command, command.args, {
        cwd: repositoryDirectory,
        env: childEnvironment,
        timeoutMs: scenario.timeoutMs,
        processKill: dependencies.processKill,
      });
    } catch (caught) {
      if (caught instanceof ProcessSignalError) child = caught.result;
      throw caught;
    }
    await writeFile(join(runDirectory, "stdout.log"), child.stdout);
    await writeFile(join(runDirectory, "stderr.log"), child.stderr);

    for (const [index, check] of (scenario.verify ?? []).entries()) {
      let outcome: ProcessResult;
      try {
        outcome = await runProcess(check.command, check.args ?? [], {
          cwd: repositoryDirectory,
          env: childEnvironment,
          timeoutMs: check.timeoutMs,
          processKill: dependencies.processKill,
        });
      } catch (caught) {
        if (caught instanceof ProcessSignalError) {
          await writeFile(join(runDirectory, `verification-${index}.stdout.log`), caught.result.stdout);
          await writeFile(join(runDirectory, `verification-${index}.stderr.log`), caught.result.stderr);
        }
        throw caught;
      }
      await writeFile(join(runDirectory, `verification-${index}.stdout.log`), outcome.stdout);
      await writeFile(join(runDirectory, `verification-${index}.stderr.log`), outcome.stderr);
      verification.push({
        command: [check.command, ...check.args ?? []],
        status: outcome.timedOut ? "timed_out" : outcome.exitCode === 0 ? "passed" : "failed",
        exitCode: outcome.exitCode,
        durationMs: outcome.durationMs,
      });
    }

    gitStatus = await requireGitOutput(repositoryDirectory, ["status", "--porcelain=v1"], "cannot capture Git status");
    await requireGit(repositoryDirectory, ["add", "--intent-to-add", "--all"], "cannot include untracked files in retained diff");
    diff = await requireGitOutput(repositoryDirectory, ["diff", "--binary", baseSha], "cannot capture retained diff");
    const names = await requireGitOutput(repositoryDirectory, ["diff", "--name-only", "-z", baseSha], "cannot list changed files");
    changedFiles = names.split("\0").filter(Boolean).sort();
    await requireGit(repositoryDirectory, ["reset", "--quiet"], "cannot restore Git index after evidence capture");
    commits = await requireGitOutput(
      repositoryDirectory,
      ["log", "--format=%H%x09%s", `${baseSha}..HEAD`],
      "cannot capture commit history",
    );
    await writeFile(join(runDirectory, "git-status.txt"), gitStatus);
    await writeFile(join(runDirectory, "diff.patch"), diff);
    diffPath = join(runRelative, "diff.patch");
    await writeFile(join(runDirectory, "commits.txt"), commits);
    commitsPath = join(runRelative, "commits.txt");

    for (const artifact of scenario.artifacts ?? []) {
      const source = join(repositoryDirectory, artifact);
      const destinationRelative = join(runRelative, "artifacts", artifact);
      try {
        await cp(source, join(manifest.outputDirectory, destinationRelative), { recursive: true });
        artifacts.push(destinationRelative);
      } catch { /* Missing requested artifacts are reflected by their absence. */ }
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    await writeFile(join(runDirectory, "stdout.log"), child.stdout);
    await writeFile(join(runDirectory, "stderr.log"), `${child.stderr}${error}\n`);
  }

  const telemetry = await collectRunSessionTelemetry(sessionDirectory);
  const parsedActual = telemetry.actualConfiguration;
  const actual: RunResult["actualConfiguration"] = parsedActual.provider && parsedActual.model && parsedActual.thinking
    ? { provider: parsedActual.provider, model: parsedActual.model, thinking: parsedActual.thinking }
    : null;

  const requested = profile.model.split("/");
  const requestedProvider = requested.shift()!;
  const configurationMatched = actual !== null
    && actual.provider === requestedProvider
    && actual.model === requested.join("/")
    && actual.thinking === profile.thinking;
  const status: RunResult["status"] = error ? "runner_error"
    : child.timedOut ? "timed_out"
    : child.exitCode !== 0 ? "child_failed"
    : telemetry.assistantFailure ? "execution_failed"
    : !telemetry.assistantTurns ? "missing_execution"
    : !configurationMatched ? "configuration_mismatch"
    : verification.some((item) => item.status !== "passed") ? "verification_failed"
    : "passed";
  const result: RunResult = {
    schemaVersion: 1,
    evaluationId: manifest.id,
    scenarioId: scenario.id,
    profileId: profile.id,
    status,
    piVersion: PINNED_PI_VERSION,
    requestedConfiguration: { model: profile.model, thinking: profile.thinking },
    executionPolicy: {
      tools: profile.execution?.tools ?? DEFAULT_TOOLS,
      packageResources: profile.package?.resources ?? {},
    },
    package: profile.package && packageSha
      ? { source: profile.package.path, ref: profile.package.ref, sha: packageSha }
      : null,
    actualConfiguration: actual,
    configurationMatched,
    telemetry,
    repository: { source: manifest.repository.path, ref: manifest.repository.ref, baseSha },
    child: {
      exitCode: child.exitCode,
      signal: child.signal,
      timedOut: child.timedOut,
      durationMs: child.durationMs,
    },
    verification,
    git: {
      status: gitStatus,
      changedFiles,
      commits: commitSummary(commits),
      diffPath,
      commitsPath,
    },
    artifacts,
    paths: {
      stdout: join(runRelative, "stdout.log"),
      stderr: join(runRelative, "stderr.log"),
      sessionDirectory: join(runRelative, "session"),
      result: join(runRelative, "result.json"),
    },
    startedAt,
    finishedAt: new Date().toISOString(),
    ...(error ? { error } : {}),
  };
  await writeFile(join(runDirectory, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export async function runEvaluation(
  input: EvalManifest,
  dependencies: EvaluationDependencies = {},
) {
  const source = { ...dependencies, agentDirectory: resolve(dependencies.agentDirectory ?? getAgentDir()) };
  assertEvaluationAllowed(source.agentDirectory, input.repository.path);
  const destination = input.outputDirectory ?? defaultOutputRoot(input);
  if (inside(destination, input.repository.path) || inside(destination, process.cwd())) {
    throw new Error("Evaluation output directory must be outside the target repository and invoking checkout");
  }
  const baseSha = await requireGit(input.repository.path, ["rev-parse", `${input.repository.ref}^{commit}`], "cannot resolve repository ref");
  const packageShas = new Map<string, string>();
  for (const profile of input.profiles) {
    if (!profile.package) continue;
    packageShas.set(
      profile.id,
      await requireGit(profile.package.path, ["rev-parse", `${profile.package.ref}^{commit}`], `cannot resolve package ref for ${profile.id}`),
    );
  }
  let outputDirectory: string;
  if (input.outputDirectory === undefined) {
    await mkdir(destination, { recursive: true });
    outputDirectory = await mkdtemp(join(destination, "run-"));
  } else {
    await mkdir(dirname(destination), { recursive: true });
    await mkdir(destination);
    outputDirectory = destination;
  }
  const manifest = { ...input, outputDirectory };
  await writeFile(join(manifest.outputDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const results: RunResult[] = [];
  for (const matrixRun of expandMatrix(manifest)) {
    results.push(await executeRun(manifest, matrixRun, baseSha, packageShas.get(matrixRun.profile.id), source));
  }
  await writeEvaluationOutputs(manifest.outputDirectory, buildCanonicalEvaluationResult(manifest, results));
  return { outputDirectory, results };
}

async function loadManifest(path: string): Promise<EvalManifest> {
  const absolutePath = resolve(path);
  let value: unknown;
  try {
    value = JSON.parse(await readFile(absolutePath, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read JSON manifest ${absolutePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseManifest(value, resolve(absolutePath, ".."));
}

async function main(args: string[]): Promise<void> {
  if (args[0] === "--report") {
    if (!args[1] || args.length > 3) throw new Error("Usage: npm run eval -- --report <results.json> [report.html]");
    await regenerateEvaluationReport(resolve(args[1]), args[2] ? resolve(args[2]) : undefined);
    return;
  }
  const manifestPath = args.find((arg) => !arg.startsWith("-"));
  if (!manifestPath) throw new Error("Usage: npm run eval -- <manifest.json> [--dry-run] | npm run eval -- --report <results.json> [report.html]");
  const manifest = await loadManifest(manifestPath);
  if (args.includes("--dry-run")) {
    process.stdout.write(`${JSON.stringify(previewManifest(manifest), null, 2)}\n`);
    return;
  }
  process.stderr.write(`Evaluation plan:\n${JSON.stringify(previewManifest(manifest), null, 2)}\n`);
  const evaluation = await runEvaluation(manifest);
  process.stdout.write(`${JSON.stringify({ evaluationId: manifest.id, ...evaluation }, null, 2)}\n`);
  if (evaluation.results.some(run => run.status !== "passed")) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
