import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLaunchCommand, launchPi } from "./launcher.ts";
import { parseHandoff } from "./sessions.ts";

const cli = fileURLToPath(new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js", import.meta.url));
const ai = fileURLToPath(new URL("../../node_modules/@earendil-works/pi-ai/dist/index.js", import.meta.url));
const extension = fileURLToPath(new URL("./index.ts", import.meta.url));
const actualTemplate = fileURLToPath(new URL("../../prompts/pac-lwot.md", import.meta.url));
const url = "https://github.com/ladislas/mypac/pull/551";
const posixQuote = (value) => `'${value.replaceAll("'", `'"'"'`)}'`;
const gui = process.env.PAC_WORKTREE_TEST_ITERM === "1";
const windows = () => execFileSync("/usr/bin/osascript", ["-e", 'tell application "iTerm2" to get id of every window'], { encoding: "utf8" }).trim().split(/,\s*/).sort();

for (const tui of ["regular", "fullscreen"]) {
	test(`pinned Pi (${tui}): fresh handoff submits once, resume and draft do not submit`, { skip: process.platform !== "darwin" }, async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "pac-worktree-runtime-")));
		try {
			const cwd = join(root, `space 'quote' $HOME \\ backslash\nnewline`);
			const agent = join(root, "agent");
			const probe = join(root, "probe.mjs");
			const output = join(root, "events.jsonl");
			mkdirSync(cwd);
			mkdirSync(agent);
			writeFileSync(probe, `import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from ${JSON.stringify(ai)};
export default (pi) => {
  const log = (event) => appendFileSync(${JSON.stringify(output)}, JSON.stringify(event) + "\\n");
  pi.registerProvider("workspace-fixture", {
    api: "openai-completions", apiKey: "fixture", baseUrl: "http://127.0.0.1:1",
    models: [{ id: "local", name: "Local", reasoning: false, input: ["text"], contextWindow: 16000, maxTokens: 1000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      const message = { role: "assistant", content: [{ type: "text", text: "offline" }], api: model.api, provider: model.provider,
        model: model.id, stopReason: "stop", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
          totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      queueMicrotask(() => { stream.push({ type: "start", partial: message }); stream.push({ type: "done", reason: "stop", message }); stream.end(); });
      return stream;
    },
  });
  pi.on("input", (event) => { log({ input: event.text }); });
  pi.on("before_agent_start", (event) => { pi.setSessionName("workspace-chooser-fixture"); log({ prompt: event.prompt }); });
  pi.on("session_start", (event, ctx) => {
    log({ cwd: ctx.cwd, editor: ctx.ui.getEditorText(), history: ctx.sessionManager.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "user").length });
    setTimeout(() => ctx.shutdown(), 450);
  });
};`);
			const args = [process.execPath, cli, "--offline", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-approve", "--no-tools", "--model", "workspace-fixture/local", "--tui-mode", tui, "--agent-dir", agent, "--extension", extension, "--extension", probe, "--prompt-template", actualTemplate];
			const wrapper = join(root, "pi");
			writeFileSync(wrapper, `#!/bin/sh\nexec ${args.map(posixQuote).join(" ")} "$@"\n`);
			chmodSync(wrapper, 0o755);
			writeFileSync(join(root, ".zshrc"), 'export PATH="$ZDOTDIR:$PATH"\n');
			const tty = join(root, "tty.exp");
			writeFileSync(tty, `set timeout 5
spawn -noecho /bin/sh -c [lindex $argv 0]
if {[lindex $argv 1] eq "resume"} {
  expect {
    -exact "Resume Session (Curren" {}
    timeout {exit 124}
    eof {exit 1}
  }
  expect {
    -exact "workspace-chooser-fixture" {exec kill -TERM [exp_pid]; close; wait; exit 0}
    timeout {exit 124}
    eof {exit 1}
  }
}
expect {
  eof {exit [lindex [wait] 3]}
  timeout {exit 124}
}
`);
			async function run(options) {
				writeFileSync(output, "");
				const readEvents = () => readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
				if (gui) {
					const original = windows();
					const result = await launchPi({ exec: async (cmd, argv) => {
						argv[argv.length - 1] = `env ZDOTDIR=${posixQuote(root)} PI_CODING_AGENT_SESSION_DIR= ${argv.at(-1)}`;
						const child = spawnSync(cmd, argv, { encoding: "utf8", timeout: 5000 });
						assert.ifError(child.error);
						return { code: child.status, stdout: child.stdout, stderr: child.stderr };
					} }, cwd, options);
					assert.equal(result.ok, true, result.error);
					for (let i = 0; i < 80; i++) {
						await delay(100);
						const events = readEvents();
						if (events.some((event) => event.cwd) && windows().join() === original.join()) return events;
					}
					assert.fail("The iTerm fixture did not run and close while preserving the original windows.");
				}
				const result = spawnSync("/usr/bin/expect", [tty, buildLaunchCommand(cwd, options), options.mode], {
					cwd: root, env: { ...process.env, ZDOTDIR: root, TERM: "xterm-256color", PI_CODING_AGENT_SESSION_DIR: "" },
					stdio: ["ignore", "pipe", "pipe"], timeout: 8000, encoding: "utf8",
				});
				assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}${result.stderr}`);
				if (options.mode === "resume") return [];
				const events = readEvents();
				assert.ok(events.some((event) => event.cwd), result.stdout + result.stderr);
				return events;
			}
			const context = `\n${url}\nKeep  double spacing, "quotes", 'apostrophes', $HOME and \\slashes.\n`;
			const invocation = parseHandoff(`"${context.replace(url, "551").replaceAll('"', '\\"')}"`).prompt(url);
			const sent = await run({ mode: "new", submit: { prompt: invocation, extension } });
			assert.deepEqual(sent.filter((event) => event.cwd), [{ cwd, editor: "", history: 0 }]);
			assert.deepEqual(sent.filter((event) => event.input), [{ input: invocation }], JSON.stringify(sent));
			const modelCalls = sent.filter((event) => event.prompt);
			assert.equal(modelCalls.length, 1, JSON.stringify(sent));
			assert.ok(modelCalls[0].prompt.includes(`**Provided arguments**: ${context}`), modelCalls[0].prompt);
			assert.deepEqual(await run({ mode: "continue" }), [{ cwd, editor: "", history: 1 }]);
			if (!gui) assert.deepEqual(await run({ mode: "resume" }), []);
			assert.deepEqual(await run({ mode: "new", draft: url }), [{ cwd, editor: `/pac-lwot ${url}`, history: 0 }]);
		} finally { rmSync(root, { force: true, recursive: true }); }
	});
}
