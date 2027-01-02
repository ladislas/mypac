import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, resolve, sep } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";

const borders = [
	"thinkingOff",
	"thinkingMinimal",
	"thinkingLow",
	"thinkingMedium",
	"thinkingHigh",
	"thinkingXhigh",
	"thinkingMax",
	"bashMode",
] as const;

// sRGB → linear RGB → OKLab (Ottosson's D65 matrices).
function lab(rgb: number[]) {
	const [r, g, b] = rgb.map((value) => value / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	const l = Math.cbrt(0.41222147 * r + 0.53633254 * g + 0.05144599 * b);
	const m = Math.cbrt(0.2119035 * r + 0.68069955 * g + 0.10739696 * b);
	const s = Math.cbrt(0.08830246 * r + 0.28171884 * g + 0.6299787 * b);
	return [
		0.21045426 * l + 0.79361779 * m - 0.00407205 * s,
		1.9779985 * l - 2.42859221 * m + 0.45059371 * s,
		0.02590404 * l + 0.78277177 * m - 0.80867577 * s,
	];
}

const palette = [
	["#b68360", "🟤"],
	["#ffcf33", "🟡"],
	["#55df72", "🟢"],
	["#ff9545", "🟠"],
	["#f4f1e7", "⚪"],
].map(([hex, circle]) => {
	const rgb = hex
		.slice(1)
		.match(/../g)!
		.map((pair) => parseInt(pair, 16));
	return { hex, circle, rgb, lab: lab(rgb) };
});

// Pi's theme proxy stays live across theme changes; cache by resolved borders, not object identity.
let lastBorders: string | undefined;
let candidates: typeof palette = [];

export function projectColor(path: string, theme: Partial<Pick<Theme, "getFgAnsi">>) {
	if (!theme.getFgAnsi) return undefined;
	const colors = borders.map((key) => theme.getFgAnsi!(key));
	const signature = colors.join("|");
	if (signature !== lastBorders) {
		const reserved: number[][] = [];
		for (const color of colors) {
			const match = /^\x1b\[38;2;(\d+);(\d+);(\d+)m$/.exec(color);
			if (!match) return undefined;
			reserved.push(lab(match.slice(1).map(Number)));
		}
		candidates = palette.filter(({ lab: [l, a, b] }) => reserved.every(([x, y, z]) => Math.hypot(l - x, a - y, b - z) >= 0.085));
		lastBorders = signature;
	}
	if (!candidates.length) return undefined;
	const home = homedir();
	const key = path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
	let hash = 0x811c9dc5;
	for (const byte of Buffer.from(key.normalize("NFC"))) hash = Math.imul(hash ^ byte, 0x01000193);
	return candidates[(hash >>> 0) % candidates.length];
}

export interface Project {
	path: string;
	name: string;
	linked: boolean;
}

/** Resolve once per checkout, never during rendering. */
export function resolveProject(cwd: string): Project {
	const git = (flag: string) =>
		execFileSync("git", ["rev-parse", "--path-format=absolute", flag], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 1000,
		}).replace(/\n$/, "");
	let path = resolve(cwd);
	let linked = false;
	try {
		// Separate queries preserve spaces and embedded newlines in either path.
		const common = git("--git-common-dir");
		linked = common !== git("--git-dir");
		path = basename(common) === ".git" ? dirname(common) : common;
	} catch {
		// Outside Git or Git unavailable: identify the folder itself.
	}
	return { path, name: (basename(path) || path).replace(/[\p{Cc}]/gu, "�"), linked };
}

export function shortBranch(branch: string): string {
	return branch.replace(/^[^/]+\/(?=(?:feature|bugfix|release)\/.+)/, "");
}
