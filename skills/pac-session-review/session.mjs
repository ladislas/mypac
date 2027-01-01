import { readFile } from "node:fs/promises";
import { createJiti } from "jiti";

// Node's native type stripping excludes installed packages under node_modules.
const jiti = createJiti(import.meta.url);
const [action, target, option, ...extra] = process.argv.slice(2);
if (action === "discover" && !extra.length) {
	const { discoverPiSessions } = await jiti.import("../../lib/pi-session-discovery.ts");
	console.log(JSON.stringify(await discoverPiSessions({ root: target, repository: option, limit: 5 })));
} else if (action === "events" && target && !extra.length) {
	const startSequence = Number(option ?? 1);
	if (!Number.isSafeInteger(startSequence) || startSequence < 1) throw new Error("Expected a positive event sequence");
	const { parseCompactPiSessionEvents } = await jiti.import("../../lib/pi-session-telemetry.ts");
	console.log(JSON.stringify(parseCompactPiSessionEvents(await readFile(target, "utf8"), { startSequence })));
} else {
	throw new Error("Usage: session.mjs discover [root [repository]] | events <selected-file> [startSequence]");
}
