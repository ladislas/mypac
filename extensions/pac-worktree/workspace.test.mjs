import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import extension from "./index.ts";

const pinned = /^wt v0\.86\.0\b/.test(spawnSync("wt", ["--version"], { encoding: "utf8" }).stdout ?? "");

test("pinned Worktrunk: remote-only PR tracks exact head, scratch uses latest remote default, short paths don't collide", { skip: !pinned }, async () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pac-workspace-wt-")));
	try {
		const config = join(root, "config");
		mkdirSync(config);
		const worktrunkConfig = join(config, "worktrunk.toml");
		writeFileSync(worktrunkConfig, "[list]\njson-schema = 2\n");
		// Use a disposable remote while keeping the configured GitHub identity.
		const remote = join(root, "remote.git");
		const url = "https://github.com/fixture/workspace";
		const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid", XDG_CONFIG_HOME: config };
		writeFileSync(env.GIT_CONFIG_GLOBAL, `[url "${remote}"]\n\tinsteadOf = ${url}\n`);
		const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
		const publisher = join(root, "publisher");
		git(root, "init", "--bare", "-b", "trunk", remote);
		git(root, "init", "-b", "trunk", publisher);
		git(publisher, "commit", "--allow-empty", "-m", "initial");
		git(publisher, "remote", "add", "origin", url);
		git(publisher, "push", "origin", "trunk");
		const first = join(root, "first clone");
		const second = join(root, "second clone");
		for (const path of [first, second]) git(root, "clone", url, path);
		git(first, "switch", "-c", "active-feature");
		git(first, "commit", "--allow-empty", "-m", "local feature");
		const original = git(first, "rev-parse", "HEAD");
		git(publisher, "commit", "--allow-empty", "-m", "new trunk tip");
		const latest = git(publisher, "rev-parse", "HEAD");
		git(publisher, "push", "origin", "trunk");
		const head = "alice/feature/12_legacy-title";
		git(publisher, "switch", "-c", head);
		git(publisher, "commit", "--allow-empty", "-m", "PR head");
		const headOid = git(publisher, "rev-parse", "HEAD");
		git(publisher, "push", "origin", head);
		const shortHead = "alice/feature/15";
		git(publisher, "branch", shortHead);
		git(publisher, "push", "origin", shortHead);

		const handlers = new Map(), notices = [];
		const pi = {
			on() {}, registerEntryRenderer() {}, registerCommand(name, { handler }) { handlers.set(name, handler); },
			async exec(command, args, { cwd } = {}) {
				if (command === "gh" && args[0] === "repo") return { code: 0, stdout: "fixture/workspace", stderr: "" };
				if (command === "gh") {
					const empty = { nodes: [], pageInfo: { hasNextPage: false } };
					const issue = { __typename: "Issue", number: 14, title: "An issue without a branch", url: "https://github.com/fixture/workspace/issues/14", labels: empty, linkedBranches: empty, closedByPullRequestsReferences: empty };
					const number = args.includes("number=16") ? 16 : 13;
					const pr = { __typename: "PullRequest", number, title: "Test PR", url: `https://github.com/fixture/workspace/pull/${number}`, headRefName: number === 16 ? shortHead : head, headRepository: { nameWithOwner: "fixture/workspace" } };
					return { code: 0, stdout: JSON.stringify(args.includes("number=14") ? issue : pr), stderr: "" };
				}
				if (command === "/usr/bin/osascript") return { code: 0, stdout: "", stderr: "" }; // GUI is checked separately.
				// Detect the remote configuration exactly as a non-rewritten GitHub clone would report it.
				if (command === "git" && args[0] === "remote" && args[1] === "get-url") return { code: 0, stdout: `${url}\n`, stderr: "" };
				const result = spawnSync(command, command === "wt" ? ["--config", worktrunkConfig, ...args] : args, { cwd, env, encoding: "utf8", timeout: 5000 });
				assert.ifError(result.error);
				return { code: result.status, stdout: result.stdout, stderr: result.stderr };
			},
		};
		extension(pi);
		async function open(cwd, args, branch) {
			await handlers.get("pac-worktree")(args, { cwd, hasUI: false, ui: { notify: (text) => notices.push(text) } });
			const summary = notices.at(-1);
			assert.match(summary, /^(Created|Reused) worktree/);
			const record = git(cwd, "worktree", "list", "--porcelain", "-z").split("\0\0").find((record) => record.split("\0").includes(`branch refs/heads/${branch}`));
			assert.ok(record, summary);
			return record.split("\0")[0].slice("worktree ".length);
		}
		assert.throws(() => git(first, "rev-parse", "--verify", `refs/remotes/origin/${head}`));
		const pr = await open(first, "13", head);
		assert.equal(git(pr, "rev-parse", "HEAD"), headOid);
		assert.equal(git(pr, "rev-parse", "--abbrev-ref", "@{upstream}"), `origin/${head}`);
		writeFileSync(join(pr, "untracked.txt"), "preserve me");
		assert.equal(await open(first, "pr 13 --new", head), pr);
		assert.equal(git(pr, "status", "--porcelain"), "?? untracked.txt");
		const remoteShort = await open(first, "pr 16", shortHead);
		assert.equal(remoteShort, join(`${first}.worktrees`, "alice-feature-15"));
		assert.equal(git(remoteShort, "rev-parse", "--abbrev-ref", "@{upstream}"), `origin/${shortHead}`);
		const local = "ladislas/feature/20";
		git(first, "branch", local);
		assert.equal(await open(first, `branch ${local}`, local), join(`${first}.worktrees`, "ladislas-feature-20"));
		const existing = join(root, "original checkout");
		const existingBranch = "ladislas/feature/21";
		git(first, "worktree", "add", "-b", existingBranch, existing);
		assert.equal(await open(first, `branch ${existingBranch}`, existingBranch), existing);
		const issue = await open(first, "14 --type bugfix", "ladislas/bugfix/14");
		assert.equal(issue, join(`${first}.worktrees`, "ladislas-bugfix-14"));
		assert.equal(git(issue, "branch", "--show-current"), "ladislas/bugfix/14");
		const scr = await open(first, "scratch benchmark", "ladislas/feature/scratch-benchmark");
		const other = await open(second, "scratch benchmark", "ladislas/feature/scratch-benchmark");
		for (const path of [scr, other]) {
			assert.equal(basename(path), "ladislas-feature-scratch-benchmark");
			assert.equal(git(path, "rev-parse", "HEAD"), latest);
		}
		assert.notEqual(scr, other);
		assert.equal(git(first, "rev-parse", "HEAD"), original);
		assert.equal(git(first, "status", "--porcelain"), "");
	} finally { rmSync(root, { force: true, recursive: true }); }
});
