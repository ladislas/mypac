import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("deep-read entrypoint forwards arguments once", async () => {
	const prompt = await readFile(new URL("../../prompts/pac-deep-read.md", import.meta.url), "utf8");

	assert.ok((await readFile(new URL("./SKILL.md", import.meta.url), "utf8")).trim());
	assert.equal(prompt.match(/\$@/g)?.length, 1);
	assert.match(prompt, /\*\*Provided arguments\*\*: \$@\s*$/);
});
