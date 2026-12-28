import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeSessionDirectory } from "../extensions/session-breakdown/helpers.ts";
import { collectRunSessionTelemetry } from "../scripts/pac-eval.ts";
import { parsePiSessionLines } from "./pi-session-telemetry.ts";

const jsonl = (records) => records.map((record) => typeof record === "string" ? record : JSON.stringify(record)).join("\n") + "\n";

test("parses trustworthy usage and configuration telemetry from a Pi session", () => {
	const parsed = parsePiSessionLines(jsonl([
		{ type: "session", id: "session-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/tmp/repo" },
		{ type: "model_change", provider: "openai-codex", modelId: "requested-model" },
		{ type: "thinking_level_change", thinkingLevel: "high" },
		{ type: "message", message: { role: "user", content: "do work" } },
		{ type: "message", message: { role: "assistant", provider: "openai-codex", model: "actual-model", usage: {
			input: 10, output: 5, cacheRead: 3, cacheWrite: 2, totalTokens: 20,
			contextTokens: 15, maxContextTokens: 100, cost: { total: 0.2, totalFromProvider: true },
		} } },
	]), "session.jsonl");

	assert.equal(parsed.sessionId, "session-1");
	assert.equal(parsed.messages, 2);
	assert.equal(parsed.assistantTurns, 1);
	assert.deepEqual(parsed.modelsUsed, new Set(["openai-codex/requested-model", "openai-codex/actual-model"]));
	assert.deepEqual(parsed.actualConfiguration, { provider: "openai-codex", model: "actual-model", thinking: "high" });
	assert.deepEqual(parsed.contextTokenSamples, [15]);
	assert.equal(parsed.maxContextTokens, 100);
	assert.equal(parsed.tokens, 20);
	assert.equal(parsed.totalCost, 0.2);
	assert.equal(parsed.availability.totalTokens, true);
	assert.equal(parsed.availability.reportedCost, true);
});

test("separates provenance while valuing subscription zero at known API rates", () => {
	const cases = [
		[{ total: 0, totalFromProvider: true }, 0, 3, 0, true],
		[{ total: 2, totalFromProvider: true }, 0, 3, 0, false],
		[{ total: 2, totalFromProvider: false }, 0, 2, 0, false],
		[{ total: 0, totalFromProvider: false }, 0, 3, 0, false],
		[{ total: 2 }, 0, 0, 2, false],
		[{ total: 0 }, 0, 3, 0, false],
		[{ total: 2, totalFromProvider: "true" }, 0, 0, 2, false],
		[2, 0, 0, 2, false],
		[undefined, 0, 3, 0, false],
		[{ totalFromProvider: true }, 0, 3, 0, false],
	];
	for (const [cost, reported, estimated, unknown, providerAvailable] of cases) {
		const parsed = parsePiSessionLines(jsonl([
			{ type: "message", message: { role: "assistant", provider: "github-copilot", model: "claude-sonnet", usage: { input: 1_000_000, cost } } },
		]));
		assert.equal(parsed.reportedCost, reported, JSON.stringify(cost));
		assert.equal(parsed.estimatedCost, estimated);
		assert.equal(parsed.unknownCost, unknown);
		assert.equal(parsed.totalCost, reported + estimated + unknown);
		assert.equal(parsed.availability.reportedCost, providerAvailable);
		assert.equal(parsed.tokens, 1_000_000);
	}
});

test("preserves Pi Codex API estimates and values billed zero without losing cache accounting", () => {
	for (const ledger of [false, true]) {
		for (const cost of [{ total: 1.234, totalFromProvider: false }, { total: 0, totalFromProvider: true }, { total: 9, totalFromProvider: true }, undefined]) {
			const usage = { input: 1_000, output: 100, cacheRead: 500, cacheWrite: 0, reasoning: 10, cost };
			const records = ledger ? [{ kind: "header", version: 4 }] : [];
			records.push({ type: "message", id: "1", message: { role: "assistant", provider: "openai-codex", model: "gpt-6-sol", usage } });
			if (ledger) records.push({ kind: "record", type: "usage", cause: "assistant", entryId: "1", usage });
			const parsed = parsePiSessionLines(jsonl(records));
			assert.equal(parsed.totalCost, cost?.totalFromProvider === false ? 1.234 : 0.0031);
			assert.equal(parsed.estimatedCost, parsed.totalCost);
			assert.equal(parsed.reportedCost, 0);
			assert.equal(parsed.tokens, 1_600);
			assert.equal(parsed.cacheReadTokens, 500);
			assert.equal(parsed.outputTokens, 100);
		}
	}
});

test("delegates Codex cache writes and long-context tiers to Pi pricing", () => {
	const parsed = parsePiSessionLines(jsonl([{ type: "message", message: {
		role: "assistant", provider: "openai-codex", model: "gpt-6-sol", usage: {
			input: 300_000, output: 100_000, cacheRead: 50_000, cacheWrite: 20_000, cacheWrite1h: 5_000,
			cost: { total: 0, totalFromProvider: true },
		},
	} }]));
	assert.ok(Math.abs(parsed.totalCost - 2.835) < 1e-12);
	assert.equal(parsed.tokens, 470_000);
	assert.equal(parsed.cacheWriteTokens, 20_000);
});

test("does not invent rates for unknown subscription models or reprice historical nonzero amounts", () => {
	for (const [provider, model, cost] of [["openai-codex", "unsupported", 0], ["github-copilot", "unsupported", 0], ["openai-codex", "gpt-6-sol", 7]]) {
		const parsed = parsePiSessionLines(jsonl([{ type: "message", message: { role: "assistant", provider, model, usage: { input: 1_000_000, cost: { total: cost } } } }]));
		assert.equal(parsed.totalCost, cost);
		assert.equal(parsed.estimatedCost, 0);
		assert.equal(parsed.unknownCost, cost);
	}
});

test("aggregates mixed per-message and per-model costs in legacy and usage-ledger sessions", () => {
	const messages = [
		{ id: "1", provider: "openrouter", model: "requested", responseModel: "byok", cost: { total: 2, totalFromProvider: true } },
		{ id: "2", provider: "openrouter", model: "byok", cost: { total: 3, totalFromProvider: false } },
		{ id: "3", provider: "anthropic", model: "historical", cost: { total: 4 } },
	];
	for (const ledger of [false, true]) {
		const records = ledger ? [{ kind: "header", version: 4 }] : [];
		for (const { cost, ...fields } of messages) {
			const usage = { input: 10, output: 5, cost };
			records.push({ type: "message", ...fields, message: { role: "assistant", usage } });
			if (ledger) records.push({ kind: "record", type: "usage", cause: "assistant", entryId: fields.id, usage });
		}
		const parsed = parsePiSessionLines(jsonl(records));
		assert.equal(parsed.reportedCost, 2);
		assert.equal(parsed.estimatedCost, 3);
		assert.equal(parsed.unknownCost, 4);
		assert.equal(parsed.totalCost, 9);
		assert.equal(parsed.tokens, 45);
		assert.deepEqual(parsed.costByModel, new Map([["openrouter/byok", 5], ["anthropic/historical", 4]]));
	}
});

test("uses per-turn total tokens as context samples when provider omits dedicated context telemetry", () => {
	const parsed = parsePiSessionLines(jsonl([
		{ type: "message", message: { role: "assistant", provider: "openai-codex", model: "luna", usage: { totalTokens: 120 } } },
		{ type: "message", message: { role: "assistant", provider: "openai-codex", model: "luna", usage: { totalTokens: 240 } } },
		{ type: "message", message: { role: "assistant", provider: "openai-codex", model: "luna", usage: { totalTokens: 180 } } },
	]));

	assert.deepEqual(parsed.contextTokenSamples, [120, 240, 180]);
	assert.equal(parsed.availability.context, true);
});

test("session-breakdown and pac-eval count ledger usage once and preserve cost provenance", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-usage-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const records = [{ kind: "header", version: 4, timestamp: "2026-05-20T10:00:00.000Z" }];
	const embedded = { input: 999, output: 999, cacheRead: 999, cacheWrite: 999, totalTokens: 3_996, cost: { total: 99 } };
	for (const [id, usage] of [
		["a", { input: 10, output: 3, cacheRead: 7, cacheWrite: 2, cost: { total: 2, totalFromProvider: true } }],
		["b", { input: 20, output: 1, cost: { total: 3, totalFromProvider: false } }],
		["c", { input: 5, cost: { total: 4 } }],
	]) {
		records.push({ type: "message", id, message: { role: "assistant", usage: embedded } });
		records.push({ kind: "record", type: "usage", cause: "assistant", entryId: id, usage });
	}
	await writeFile(join(root, "2026-05-20T10-00-00-000Z_usage.jsonl"), jsonl(records));

	const report = await analyzeSessionDirectory({ root, now: new Date("2026-05-22T12:00:00Z") });
	const week = report.ranges.get(7);
	assert.equal(week.totalMessages, 3);
	assert.equal(week.inputTokens, 35);
	assert.equal(week.outputTokens, 4);
	assert.equal(week.cacheReadTokens, 7);
	assert.equal(week.cacheWriteTokens, 2);
	assert.equal(week.totalTokens, 48);
	assert.equal(week.totalCost, 9);
	assert.equal(week.estimatedCost, 3);

	const run = await collectRunSessionTelemetry(root);
	assert.equal(run.messages, 3);
	assert.deepEqual(run.tokens, { input: 35, output: 4, cacheRead: 7, cacheWrite: 2, total: 48 });
	assert.deepEqual(run.cost, { reported: 2, estimated: 3, unknown: 4, total: 9, currency: "USD" });
});

test("partial malformed sessions retain exposed facts and mark unavailable usage", () => {
	const parsed = parsePiSessionLines(jsonl([
		{ type: "session", id: "partial", timestamp: "2026-01-01T00:00:00.000Z" },
		{ type: "model_change", provider: "anthropic", modelId: "claude" },
		"{broken",
	]), "session.jsonl");

	assert.equal(parsed.sessionId, "partial");
	assert.equal(parsed.skippedLines, 1);
	assert.equal(parsed.tokens, 0);
	assert.equal(parsed.availability.totalTokens, false);
	assert.equal(parsed.availability.reportedCost, false);
	assert.deepEqual(parsed.actualConfiguration, { provider: "anthropic", model: "claude", thinking: null });
});
