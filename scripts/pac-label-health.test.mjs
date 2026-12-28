import assert from "node:assert/strict";
import test from "node:test";

import { REQUIRED_PAC_LABELS } from "../extensions/pac-setup-workflows/config.ts";
import {
	MANAGED_COMMENT_MARKER,
	analyzeIssueLabelHealth,
	reconcileManagedComment,
	renderWarningComment,
} from "./pac-label-health.ts";

const repositoryLabels = REQUIRED_PAC_LABELS.map((label) => ({ ...label }));

function analyze(issueLabels, labels = repositoryLabels) {
	return analyzeIssueLabelHealth({ issueLabels, repositoryLabels: labels });
}

test("analyzeIssueLabelHealth accepts one state and one execution label", () => {
	const result = analyze(["pac:ready_for_agent", "pac:afk", "pac:prd"]);

	assert.deepEqual(result.problems, []);
});

test("analyzeIssueLabelHealth detects conflicting state labels", () => {
	const result = analyze(["pac:needs_triage", "pac:ready_for_agent"]);

	assert.equal(result.problems[0].kind, "conflicting-state");
	assert.match(result.problems[0].message, /pac:needs_triage/);
	assert.match(result.problems[0].message, /pac:ready_for_agent/);
});

test("analyzeIssueLabelHealth detects conflicting execution labels", () => {
	const result = analyze(["pac:hitl", "pac:afk"]);

	assert.equal(result.problems[0].kind, "conflicting-execution");
});

test("analyzeIssueLabelHealth detects legacy labels", () => {
	const result = analyze(["needs triage", "prd"]);

	assert.deepEqual(
		result.problems.filter((problem) => problem.kind === "legacy-label").map((problem) => problem.message),
		[
			"Legacy label `needs triage` is present. Replace it with `pac:needs_triage`.",
			"Legacy label `prd` is present. Replace it with `pac:prd`.",
		],
	);
});

test("analyzeIssueLabelHealth detects required label setup drift", () => {
	const labels = repositoryLabels.map((label) =>
		label.name === "pac:prd" ? { ...label, color: "C5DEF5", description: "old description" } : label,
	);
	const result = analyze(["pac:prd"], labels);

	assert.equal(result.problems.length, 1);
	assert.equal(result.problems[0].kind, "drifted-required-label");
	assert.match(result.problems[0].message, /pac:prd/);
	assert.match(result.problems[0].message, /color #C5DEF5 should be #BFDADC/);
});

test("analyzeIssueLabelHealth detects missing required labels", () => {
	const labels = repositoryLabels.filter((label) => label.name !== "pac:afk");
	const result = analyze([], labels);

	assert.equal(result.problems.length, 1);
	assert.equal(result.problems[0].kind, "missing-required-label");
	assert.match(result.problems[0].message, /pac:afk/);
});

test("renderWarningComment includes the managed marker and problem list", () => {
	const body = renderWarningComment({
		problems: [{ kind: "legacy-label", message: "Legacy label `prd` is present." }],
	});

	assert.match(body, new RegExp(MANAGED_COMMENT_MARKER));
	assert.match(body, /Pac label-health warning/);
	assert.match(body, /Legacy label `prd` is present\./);
});

const actionsBot = { id: 41898282, type: "Bot" };
const quote = { id: 1, user: { id: 101, type: "User" }, body: `> ${MANAGED_COMMENT_MARKER}` };
const ignored = [
	{ id: 2, user: { id: 102, type: "Bot" }, body: MANAGED_COMMENT_MARKER },
	{ id: 3, body: MANAGED_COMMENT_MARKER },
	{ id: 4, user: null, body: MANAGED_COMMENT_MARKER },
	{ id: 5, user: actionsBot, body: "unrelated" },
];

for (const position of ["first", "last"]) {
	test(`reconcileManagedComment only mutates owned warnings with a human quote ${position}`, async () => {
		const comments = [
			...ignored,
			{ id: 6, user: actionsBot, body: MANAGED_COMMENT_MARKER },
			{ id: 7, user: actionsBot, body: MANAGED_COMMENT_MARKER },
		];
		if (position === "first") comments.unshift({ ...quote });
		else comments.push({ ...quote });

		const calls = [];
		const client = {
			async fetchComments() {
				return comments;
			},
			async createComment(issueNumber, body) {
				calls.push(["create", issueNumber, body]);
				comments.push({ id: 8, user: actionsBot, body });
			},
			async updateComment(id, body) {
				calls.push(["update", id, body]);
				const index = comments.findIndex((comment) => comment.id === id);
				comments[index] = { ...comments[index], body };
			},
			async deleteComment(id) {
				calls.push(["delete", id]);
				comments.splice(comments.findIndex((comment) => comment.id === id), 1);
			},
		};
		const check = (result) => reconcileManagedComment({ client, issueNumber: 203, result });
		const bad = analyze(["pac:hitl", "pac:afk"]);
		const healthy = analyze([]);
		const warning = renderWarningComment(bad);

		assert.equal(await check(bad), "updated");
		assert.equal(await check(bad), "unchanged");
		assert.equal(await check(healthy), "deleted");
		assert.equal(await check(healthy), "unchanged");
		assert.equal(await check(bad), "created");
		assert.equal(await check(bad), "unchanged");
		assert.deepEqual(calls, [
			["delete", 7],
			["update", 6, warning],
			["delete", 6],
			["create", 203, warning],
		]);
	});
}
