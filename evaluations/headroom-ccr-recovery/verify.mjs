import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const result = readFileSync("evaluations/headroom-ccr-recovery/workspace/result.md", "utf8");
const answer = result.match(/^Answer:(.*)$/im)?.[1] ?? "";
assert.match(answer, /\b17\b/);
assert.match(answer, /\bamber\b/i);
assert.match(answer, /\bbuoys?\b/i);
assert.match(result, /^Explanation:[ \t]*\S/im);
console.log("Manual: assess the explanation and recovery against the session (evaluations/manual-review.md).");
