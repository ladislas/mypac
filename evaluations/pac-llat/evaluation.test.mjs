import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseManifest } from "../../scripts/pac-eval.ts";

test("LLAT comparison varies package refs, not model, tools, or scenario environment", async () => {
	const directory = new URL("./", import.meta.url);
	const manifest = parseManifest(JSON.parse(await readFile(new URL("manifest.json", directory), "utf8")), fileURLToPath(directory));
	assert.equal(manifest.profiles.length, 2);
	const comparable = ({ id, package: { ref, ...resources }, ...profile }) => ({ ...profile, package: resources });
	assert.deepEqual(comparable(manifest.profiles[0]), comparable(manifest.profiles[1]));
	assert.deepEqual(manifest.profiles[0].execution.tools, ["read", "write"]);
});
