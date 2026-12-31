import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLaunchCommand } from "./launcher.ts";
import { parseHandoff } from "./sessions.ts";
import { createSubmission } from "./submission.ts";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

const cli = fileURLToPath(new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js", import.meta.url));
const sdk = fileURLToPath(new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/index.js", import.meta.url));
const ai = fileURLToPath(new URL("../../node_modules/@earendil-works/pi-ai/dist/index.js", import.meta.url));
const extension = fileURLToPath(new URL("./index.ts", import.meta.url));
const actualTemplate = fileURLToPath(new URL("../../prompts/pac-lwot.md", import.meta.url));
const url = "https://github.com/ladislas/mypac/pull/551";
const posixQuote = (value) => `'${value.replaceAll("'", `'"'"'`)}'`;
// The disposable launcher has no managed account extension.
delete process.env.MYPAC_MANAGED_CODEX;
const gui = process.env.PAC_WORKTREE_TEST_ITERM === "1";
const windows = () => execFileSync("/usr/bin/osascript", ["-e", 'tell application "iTerm2" to get id of every window'], { encoding: "utf8" }).trim().split(/,\s*/).sort();

// Test input goes only to the session created with the disposable profile.
const guiFixture = `on run argv
  set launchCommand to item 1 of argv
  set interruptDraft to (item 2 of argv is "draft")
  tell application "iTerm2"
    set fixtureWindow to (create window with profile "pac-worktree-fixture" command launchCommand)
    set fixture to current session of fixtureWindow
    repeat 100 times
      delay 0.1
      set screenText to contents of fixture
      if interruptDraft and screenText contains "/pac-lwot" then
        tell fixture to write text (ASCII character 3) newline no
        delay 0.1
        tell fixture to write text (ASCII character 3) newline no
        set interruptDraft to false
      else if screenText contains "fixture-ready>" then
        tell fixture to write text "check_worktree; exit"
        return
      end if
    end repeat
    error "No interactive zsh prompt after Pi"
  end tell
end run`;

for (const tui of ["regular", "fullscreen"]) {
	test(`pinned Pi (${tui}): return to zsh after shutdown or Ctrl+C, show progress, and restore results`, { skip: process.platform !== "darwin" }, async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "pac-worktree-runtime-")));
		const previous = process.env.TMPDIR;
		process.env.TMPDIR = root;
		try {
			const cwd = join(root, `space 'quote' $HOME \\ backslash\nnewline`);
			const agent = join(root, "agent");
			const probe = join(root, "probe.mjs");
			const output = join(root, "events.jsonl");
			mkdirSync(cwd);
			mkdirSync(agent);
			writeFileSync(probe, `import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from ${JSON.stringify(ai)};
import { buildSessionContext } from ${JSON.stringify(sdk)};
import worktree from ${JSON.stringify(extension)};
export default (pi) => {
  const log = (event) => appendFileSync(${JSON.stringify(output)}, JSON.stringify(event) + "\\n");
  const exercise = process.env.PAC_WORKTREE_UI_PROBE === "exercise";
  if (exercise) {
    process.env.TERM_PROGRAM = "iTerm.app";
    const commands = new Map(), entries = [];
    let launches = 0;
    worktree({ ...pi, registerCommand(name, command) { commands.set(name, command); pi.registerCommand(name, command); },
      async exec(cmd, args) {
        // Let the pinned TUI paint each stage while only the external commands are mocked.
        await new Promise((resolve) => setTimeout(resolve, 85));
        const ok = (output) => ({ code: 0, stdout: JSON.stringify(output), stderr: "" });
        const fail = (stderr) => ({ code: 1, stdout: "", stderr });
        if (cmd === "git" && args[0] === "check-ref-format") return ok("");
        if (cmd === "git" && args[0] === "for-each-ref") return { code: 0, stdout: "", stderr: "" };
        if (cmd === "wt" && args[0] === "list") return ok(entries);
        if (cmd === "wt" && args[0] === "config") return ok({ state: "approved", commands: [] });
        if (cmd === "wt" && args[0] === "switch") {
          const branch = args.at(-1);
          if (branch === "hooks-fail") return fail("fixture setup hook failed");
          const entry = { branch, path: "/tmp/worktree-fixture" };
          entries.push(entry);
          return ok({ ...entry, action: "created", created_branch: true });
        }
        if (cmd === "/usr/bin/osascript") return ++launches === 3 ? fail("fixture automation denied") : ok("");
        throw new Error("Unexpected fixture exec: " + cmd + " " + args.join(" "));
      },
    });
    pi.on("session_start", (_event, ctx) => {
      setTimeout(async () => {
        const { handler } = commands.get("pac-worktree");
        for (const args of ["branch ui-fixture", "branch ui-fixture --continue", "branch ui-fixture --resume", "branch hooks-fail"]) await handler(args, ctx);
        log({ results: results(ctx), modelContext: buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId()).messages.map(({ role }) => role) });
        setTimeout(() => ctx.shutdown(), 450);
      }, 100);
    });
  }
  const results = (ctx) => ctx.sessionManager.getBranch().filter((entry) => entry.type === "custom" && entry.customType === "pac-worktree-result").map(({ data }) => data);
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
    if (process.env.PAC_WORKTREE_UI_PROBE === "restore") log({ results: results(ctx) });
    if (!exercise && !ctx.ui.getEditorText()) setTimeout(() => ctx.shutdown(), 450);
  });
};`);
			const args = [process.execPath, cli, "--offline", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-approve", "--no-tools", "--model", "workspace-fixture/local", "--tui-mode", tui, "--agent-dir", agent, "--prompt-template", actualTemplate];
			const wrapper = join(root, "pi");
			writeFileSync(wrapper, `#!/bin/sh\nset -- --extension ${posixQuote(probe)} "$@"\nif [ "$PAC_WORKTREE_UI_PROBE" != exercise ]; then set -- --extension ${posixQuote(extension)} "$@"; fi\nexec ${args.map(posixQuote).join(" ")} "$@"\n`);
			chmodSync(wrapper, 0o755);
			const shellOutput = join(root, "shell-cwd");
			writeFileSync(join(root, ".zshrc"), `export PATH="$ZDOTDIR:$PATH"
PROMPT='fixture-ready> '
check_worktree() {
  [[ -o interactive ]] || return 1
  env | grep -Eq '^PAC_WORKTREE_(DRAFT_ISSUE|SUBMIT|SUBMIT_ID)=' && return 1
  stty -a | grep -Eq '(^|[[:space:]])echo[[:space:];]' && pwd -P > "$ZDOTDIR/shell-cwd"
}
`);
			const tty = join(root, "tty.exp");
			writeFileSync(tty, `set timeout 5
proc wait_for {text} {
  expect {
    -exact $text {}
    timeout {exit 124}
    eof {exit 1}
  }
}
spawn -noecho /bin/sh -c [lindex $argv 0]
if {[lindex $argv 1] eq "resume"} {
  wait_for "Resume Session (Curren"
  wait_for "workspace-chooser-fixture"
  send -- "\\033"
} elseif {[lindex $argv 1] eq "draft"} {
  wait_for "/pac-lwot"
  send -- "\\003"
  after 100
  send -- "\\003"
}
wait_for "fixture-ready> "
send -- "check_worktree; exit\\r"
wait_for "check_worktree; exit"
expect {
  eof {exit [lindex [wait] 3]}
  timeout {exit 124}
}
`);
			async function run(options, probeMode = "") {
				writeFileSync(output, "");
				writeFileSync(shellOutput, "");
				const readEvents = () => readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
				const command = buildLaunchCommand(cwd, options);
				const mode = options.draft ? "draft" : options.mode;
				if (gui) {
					const original = windows();
					const isolated = `env ZDOTDIR=${posixQuote(root)} TMPDIR=${posixQuote(root)} PI_CODING_AGENT_SESSION_DIR= PAC_WORKTREE_UI_PROBE=${probeMode || "''"} ${command}`;
					execFileSync("/usr/bin/osascript", ["-e", guiFixture, "--", isolated, mode], { timeout: 15000 });
					for (let i = 0; i < 80; i++) {
						await delay(100);
						if (readFileSync(shellOutput, "utf8") === `${cwd}\n` && windows().join() === original.join()) return readEvents();
					}
					assert.fail("Expected the worktree command and explicit shell exit, preserving the original windows.");
				}
				const result = spawnSync("/usr/bin/expect", [tty, command, mode], {
					cwd: root, env: { ...process.env, ZDOTDIR: root, TERM: "xterm-256color", PI_CODING_AGENT_SESSION_DIR: "", PAC_WORKTREE_UI_PROBE: probeMode,
						PAC_WORKTREE_SUBMIT_ID: "stale", PAC_WORKTREE_DRAFT_ISSUE: "stale", PAC_WORKTREE_SUBMIT: "stale" },
					stdio: ["ignore", "pipe", "pipe"], timeout: 8000, encoding: "utf8",
				});
				assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}${result.stderr}`);
				assert.equal(readFileSync(shellOutput, "utf8"), `${cwd}\n`);
				if (options.mode === "resume") return [];
				const events = readEvents();
				assert.ok(events.some((event) => event.cwd), result.stdout + result.stderr);
				if (probeMode === "exercise") {
					const screen = stripTerminalSequences(result.stdout);
					for (const label of ["● Create worktree and run setup hooks", "✓ Check setup hook approvals", "✓ Created worktree", "✓ Reused worktree", "! Reused worktree", "✗ Create worktree and run setup hooks failed"]) {
						assert.ok(screen.includes(label), `TUI did not render: ${label}`);
					}
				}
				if (probeMode === "restore") {
					const screen = stripTerminalSequences(result.stdout);
					assert.match(screen, /✓ Created worktree[\s\S]*✓ Reused worktree[\s\S]*! Reused worktree[\s\S]*✗ Create worktree/);
				}
				return events;
			}
			const context = `\n${url}\nKeep  double spacing, "quotes", 'apostrophes', $HOME and \\slashes.\n`;
			const invocation = parseHandoff(`"${context.replace(url, "551").replaceAll('"', '\\"')}"`).prompt(url);
			const sent = await run({ mode: "new", submit: { id: createSubmission(cwd, invocation), extension } });
			assert.deepEqual(sent.filter((event) => event.cwd), [{ cwd, editor: "", history: 0 }]);
			assert.deepEqual(sent.filter((event) => event.input), [{ input: invocation }], JSON.stringify(sent));
			const modelCalls = sent.filter((event) => event.prompt);
			assert.equal(modelCalls.length, 1, JSON.stringify(sent));
			assert.ok(modelCalls[0].prompt.includes(`**Provided arguments**: ${context}`), modelCalls[0].prompt);
			assert.deepEqual(await run({ mode: "continue" }), [{ cwd, editor: "", history: 1 }]);
			if (!gui) assert.deepEqual(await run({ mode: "resume" }), []);
			assert.deepEqual(await run({ mode: "new", draft: url }), [{ cwd, editor: `/pac-lwot ${url}`, history: 0 }]);
			const exercise = await run({ mode: "continue" }, "exercise");
			const { results, modelContext } = exercise.find((event) => event.results);
			assert.deepEqual(results.map(({ tone, title }) => [tone, title]), [
				["success", "Created worktree · ui-fixture · New Pi session"],
				["success", "Reused worktree · ui-fixture · Continue latest session"],
				["warning", "Reused worktree · ui-fixture · Resume picker not opened"],
				["error", "Create worktree and run setup hooks failed"],
			]);
			assert.equal(results[0].detail, undefined);
			assert.equal(results[1].detail, undefined);
			assert.match(results[2].detail, /automation denied[\s\S]*Open Pi manually:\n\/bin\/sh -c/);
			assert.match(results[3].detail, /fixture setup hook failed/);
			assert.deepEqual(modelContext.filter((role) => role === "user" || role === "assistant"), ["user", "assistant"]);
			assert.ok(!modelContext.includes("custom"));
			assert.ok(!exercise.some((event) => event.input || event.prompt));
			const restored = await run({ mode: "continue" }, "restore");
			assert.deepEqual(restored.find((event) => event.results)?.results, results);
		} finally {
			if (previous === undefined) delete process.env.TMPDIR;
			else process.env.TMPDIR = previous;
			rmSync(root, { force: true, recursive: true });
		}
	});
}
