import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { projectColor, resolveProject, shortBranch } from "./project-display.ts";

const { loadThemeFromPath } = await import(
	new URL("./modes/interactive/theme/theme.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
);
const theme = (name) => loadThemeFromPath(`themes/${name}.json`, "truecolor");

test("Night Owl assigns the approved colors and circles by home-relative path", () => {
	const owl = theme("nightowl");
	for (const [repo, hex, circle] of [
		["ladislas/mypac", "#ff9545", "🟠"],
		["elvadigital/tmmt-web", "#55df72", "🟢"],
		["ladislas/dotfiles", "#ffcf33", "🟡"],
	]) {
		const color = projectColor(join(homedir(), "dev", repo), owl);
		assert.equal(color.hex, hex);
		assert.equal(color.circle, circle);
	}
	assert.deepEqual(projectColor("/é", owl), projectColor("/e\u0301", owl));
});

test("rechecks border colors when the active theme changes and falls back without RGB", () => {
	let active = theme("nord");
	const live = { getFgAnsi: (key) => active.getFgAnsi(key) };
	for (const [name, expected] of [
		["nord", "🟠🟢🟡⚪"],
		["gruvbox-dark", "🟡⚪🟢"],
	]) {
		active = theme(name);
		const palette = new Set(Array.from({ length: 60 }, (_, i) => projectColor(`/repo${i}`, live)?.circle));
		assert.deepEqual(palette, new Set(expected));
	}
	assert.equal(projectColor("/tmp", { getFgAnsi: () => "" }), undefined);
	const reserved = ["182;131;96", "255;207;51", "85;223;114", "255;149;69", "244;241;231"];
	assert.equal(projectColor("/tmp", { getFgAnsi: () => "\x1b[38;2;" + (reserved.pop() ?? "0;0;0") + "m" }), undefined);
});

test("nested main and two arbitrarily named detached worktrees share identity", (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "display-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "試 project ");
	mkdirSync(path);
	assert.deepEqual(resolveProject(join(path, ".")), { path, name: "試 project ", linked: false });
	const git = (...args) => execFileSync("git", args, { cwd: path });
	git("init", "-q");
	git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "init", "--allow-empty", "--no-gpg-sign");
	for (const checkout of [path, join(root, "other"), join(root, "second")]) {
		if (checkout !== path) git("worktree", "add", "-q", "--detach", checkout);
		const nested = join(checkout, "nested");
		mkdirSync(nested);
		assert.deepEqual(resolveProject(nested), { path, name: "試 project ", linked: checkout !== path });
	}
});

test("only shortens recognized owner-prefixed branches", () => {
	for (const type of ["feature", "release", "bugfix"]) assert.equal(shortBranch(`me/${type}/a/b`), `${type}/a/b`);
	for (const name of ["main", "detached", "me/hotfix/a", "feature/713"]) assert.equal(shortBranch(name), name);
});
