import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { Agent } from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai/models";
import { createCodexGuard } from "./codex-guard.ts";

function slot(accountId) {
	const claim = { "https://api.openai.com/auth": { chatgpt_account_id: accountId } };
	return { accountId, apiKey: `synthetic.${Buffer.from(JSON.stringify(claim)).toString("base64")}.test` };
}

const context = { messages: [{ role: "user", content: "hello", timestamp: 1 }] };
const completed = 'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n';

async function fixture(t, respond = (_req, res) => res.end(completed)) {
	const attempts = [];
	const server = createServer((req, res) => {
		const account = req.headers["chatgpt-account-id"];
		attempts.push([req.url, account, req.headers.authorization === `Bearer ${slot(account).apiKey}`]);
		req.resume();
		res.setHeader("content-type", "text/event-stream");
		respond(req, res);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => { server.close(); server.closeAllConnections(); });
	const session = { isIdle: true, isRetrying: false, pendingMessageCount: 0 };
	const state = { repository: "repo:1", slots: { a: slot("A"), b: slot("B") } };
	const guard = createCodexGuard({
		session, repository: () => state.repository, resolve: id => state.slots[id],
		other: { streamSimple() { state.delegated = true; throw new Error("ordinary provider"); } },
		fetch(url, init) {
			assert.equal(url, "https://chatgpt.com/backend-api/codex/responses");
			return fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, init);
		},
	});
	const models = createModels();
	models.setProvider(guard.provider);
	const [model] = await models.getAvailable("openai-codex");
	assert.ok(model);
	session.agent = new Agent({ initialState: { model }, streamFn: guard.models.streamSimple });
	return { guard, models, model, session, state, attempts };
}

test("catalog is available pending selection; only reserved full and simple calls reach direct SSE", async t => {
	const { guard, models, model, attempts } = await fixture(t);
	assert.equal(await models.getAuth(model), undefined);
	await assert.rejects(guard.run(() => models.complete(model, context)), /select/i);
	await guard.select("a");
	assert.equal((await models.completeSimple(model, context)).stopReason, "error");
	for (const method of ["complete", "completeSimple"]) {
		const result = await guard.run(() => models[method](model, context));
		assert.equal(result.stopReason, "stop", result.errorMessage);
	}
	assert.deepEqual(attempts, Array(2).fill(["/backend-api/codex/responses", "A", true]));
});

test("reserve before preparation, hold across turns and queued Pi work, serialize selection", async t => {
	const { guard, model, session, attempts } = await fixture(t);
	await guard.select("a");
	const prepared = Promise.withResolvers();
	const prompt = guard.run(async () => {
		await prepared.promise;
		await session.agent.prompt("first");
		await assert.rejects(guard.select("b"));
		await session.agent.prompt("continuation");
	});
	await assert.rejects(guard.select("b"), /idle/);
	prepared.resolve();
	await prompt;
	assert.deepEqual(attempts.map(a => a[1]), ["A", "A"]);
	session.agent.followUp(context.messages[0]);
	await assert.rejects(guard.select("b"), /idle/);
	session.agent.clearFollowUpQueue();
	for (const [field, value] of [["isIdle", false], ["isRetrying", true], ["pendingMessageCount", 1], ["pendingMessageCount", undefined]]) {
		const prior = session[field];
		session[field] = value;
		await assert.rejects(guard.select("b"), /idle/);
		session[field] = prior;
	}
	const choice = Promise.withResolvers();
	const switching = guard.select(() => choice.promise);
	await assert.rejects(guard.select("a"));
	assert.equal((await guard.models.complete(model, context)).stopReason, "error");
	session.pendingMessageCount = 1;
	choice.resolve("b");
	await assert.rejects(switching, /idle/);
	session.pendingMessageCount = 0;
	await guard.select(async () => undefined);
	await guard.models.completeSimple(model, context);
	assert.deepEqual(attempts.map(a => a[1]), ["A", "A", "A"]);
});

test("reject overrides, proxy routes, warming and identity drift before the first attempt", async t => {
	const { guard, model, state, attempts } = await fixture(t);
	await guard.select("a");
	for (const method of ["complete", "completeSimple"]) {
		for (const [patch, options] of [
			[{}, { apiKey: slot("B").apiKey }], [{}, { headers: { AuThOrIzAtIoN: "other" } }],
			[{ headers: { "ChatGPT-Account-Id": "B" } }], [{}, { transformHeaders: () => ({ "chatgpt-account-id": "B" }) }],
			[{ baseUrl: "http://127.0.0.1:9999" }], [{ provider: "other" }], [{ api: "openai-responses" }],
			[{}, { fetch: () => { state.delegated = true; } }], [{}, { disableContinuation: true }],
		]) {
			assert.equal((await guard.models[method]({ ...model, ...patch }, context, options)).stopReason, "error");
		}
	}
	state.slots.a = slot("B");
	assert.equal((await guard.models.complete(model, context)).stopReason, "error");
	state.slots.a = { ...slot("B"), accountId: "A" };
	assert.equal((await guard.models.complete(model, context)).stopReason, "error");
	assert.equal(state.delegated, undefined);
	assert.deepEqual(attempts, []);
});

test("reject identity headers added after provider validation, before native SSE dispatch", async t => {
	const { guard, model, attempts } = await fixture(t);
	await guard.select("a");
	for (const method of ["complete", "completeSimple"]) {
		for (const name of ["Proxy-Authorization", "Cookie", "X-Api-Key", "OpenAI-Organization", "OpenAI-Project", "Host"]) {
			const transformed = { "x-trace": "test" };
			const result = await guard.models[method](model, context, {
				transformHeaders: async () => transformed,
				onPayload: () => { transformed[name] = "conflict"; },
			});
			assert.equal(attempts.length, 0, `${method}: ${name}`);
			assert.equal(result.stopReason, "error");
		}
		const result = await guard.models[method]({ ...model }, context, {
			onPayload: (_body, request) => { request.headers = { CoOkIe: "conflict" }; },
		});
		assert.equal(result.stopReason, "error");
		assert.deepEqual(attempts, []);
	}
});

test("preserve native SSE, session and ordinary transformed headers", async t => {
	let headers;
	const { guard, model, attempts } = await fixture(t, (req, res) => {
		headers = req.headers;
		res.end(completed);
	});
	await guard.select("a");
	const result = await guard.models.completeSimple(model, context, {
		sessionId: "synthetic-session", transformHeaders: () => ({ "x-trace": "test" }),
	});
	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.deepEqual(attempts, [["/backend-api/codex/responses", "A", true]]);
	assert.equal(headers.accept, "text/event-stream");
	assert.equal(headers.originator, "pi");
	assert.equal(headers["openai-beta"], "responses=experimental");
	assert.equal(headers["session-id"], "synthetic-session");
	assert.equal(headers["x-trace"], "test");
});

test("Headroom fixture never owns Codex; only unbound ordinary routes pass through", async t => {
	const { guard, model, state, attempts } = await fixture(t);
	const other = { ...model, provider: "openai", api: "openai-responses" };
	for (const repository of ["repo:1", null]) {
		state.repository = repository;
		await guard.select("a");
		assert.equal(guard.provider.mypacHeadroomAllows("openai-codex"), false);
		assert.equal(guard.provider.mypacHeadroomAllows("openai"), repository === null);
		await guard.models.completeSimple(other, context);
		assert.equal(!!state.delegated, repository === null);
	}
	assert.deepEqual(attempts, []);
});

test("ordinary native retries keep the admitted identity", async t => {
	let first = true;
	const { guard, model, attempts } = await fixture(t, (_req, res) => {
		if (!first) return res.end(completed);
		first = false;
		res.writeHead(429, { "retry-after-ms": "1" });
		res.end("rate limit");
	});
	await guard.select("a");
	const result = await guard.models.completeSimple(model, context, { maxRetries: 1 });
	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.deepEqual(attempts, Array(2).fill(["/backend-api/codex/responses", "A", true]));
});

test("independent completion holds selection across native SSE retry and rechecks policy", async t => {
	const backoff = Promise.withResolvers();
	const { guard, model, state, attempts } = await fixture(t, (_req, res) => {
		res.writeHead(429, { "retry-after-ms": "25" });
		res.end("rate limit");
	});
	await guard.select("a");
	const completion = guard.models.complete(model, context, { maxRetries: 1, onResponse: () => backoff.resolve() });
	await assert.rejects(guard.select("b"), /idle/);
	await backoff.promise;
	await assert.rejects(guard.select("b"), /idle/);
	state.repository = "repo:2";
	assert.notEqual((await completion).stopReason, "stop");
	assert.equal(attempts.length, 1);
	await guard.select("b");
});

test("cancelled work and its late continuations cannot enter a newer generation", async t => {
	const { guard, model, attempts } = await fixture(t);
	await guard.select("a");
	const late = Promise.withResolvers();
	let continuation, emit;
	const events = [];
	await guard.run(async () => {
		emit = guard.bind(value => events.push(value));
		emit("active");
		continuation = late.promise.then(() => guard.models.completeSimple(model, context));
		const controller = new AbortController();
		const result = await guard.models.complete(model, context, {
			signal: controller.signal, onPayload: () => { controller.abort(); },
		});
		assert.equal(result.stopReason, "aborted");
	});
	await guard.select("b");
	emit("late");
	assert.deepEqual(events, ["active"]);
	late.resolve();
	assert.equal((await continuation).stopReason, "error");
	await guard.models.completeSimple(model, context);
	assert.deepEqual(attempts, [["/backend-api/codex/responses", "B", true]]);
});

test("aborting during payload preparation revokes callbacks and nested submissions before settlement", async t => {
	const { guard, model, models, attempts } = await fixture(t);
	await guard.select("a");
	for (const target of [guard.models, models]) {
		const controller = new AbortController();
		const events = [];
		let continuation;
		const result = await guard.run(() => target.completeSimple(model, context, {
			signal: controller.signal,
			async onPayload() {
				const emit = guard.bind(value => events.push(value));
				controller.abort();
				emit("cancelled");
				continuation = await guard.models.complete(model, context);
			},
		}));
		assert.equal(result.stopReason, "aborted");
		assert.deepEqual(attempts, []);
		assert.deepEqual(events, []);
		assert.notEqual(continuation.stopReason, "stop");
	}
	await guard.select("b");
});

test("a child signal cannot override cancellation of the originating request", async t => {
	const { guard, model, attempts } = await fixture(t);
	await guard.select("a");
	const controller = new AbortController();
	let child;
	const result = await guard.models.complete(model, context, {
		signal: controller.signal,
		async onPayload() {
			child = await guard.models.completeSimple(model, context, {
				signal: new AbortController().signal,
				onPayload: () => { controller.abort(); },
			});
		},
	});
	assert.equal(child.stopReason, "aborted");
	assert.equal(result.stopReason, "aborted");
	assert.deepEqual(attempts, []);
	await guard.select("b");
});

test("a detached registry stream holds selection even after the caller returns", async t => {
	const received = Promise.withResolvers();
	const { guard, models, model, attempts } = await fixture(t, (_req, res) => received.resolve(res));
	await guard.select("a");
	let completion;
	const response = await guard.run(() => {
		completion = models.completeSimple(model, context);
		return received.promise;
	});
	await assert.rejects(guard.select("b"), /idle/);
	response.end(completed);
	await completion;
	await guard.select("b");
	assert.deepEqual(attempts, [["/backend-api/codex/responses", "A", true]]);
});

test("detached registry work cannot start a retry after its admission closes", async t => {
	const received = Promise.withResolvers();
	const { guard, models, model, attempts } = await fixture(t, (_req, res) => {
		if (attempts.length === 1) received.resolve(res);
		else res.end(completed);
	});
	await guard.select("a");
	let completion;
	const response = await guard.run(() => {
		completion = models.complete(model, context, { maxRetries: 1 });
		return received.promise;
	});
	response.writeHead(429, { "retry-after-ms": "1" });
	response.end("rate limit");
	await completion;
	assert.equal(attempts.length, 1);
	await guard.select("b");
});

test("cancel an in-flight call without replay or blocking the next selection", async t => {
	const received = Promise.withResolvers();
	const { guard, model, attempts } = await fixture(t, (_req, res) => received.resolve(res));
	await guard.select("a");
	const controller = new AbortController();
	const result = guard.models.completeSimple(model, context, { signal: controller.signal });
	const response = await received.promise;
	await assert.rejects(guard.select("b"), /idle/);
	controller.abort();
	assert.equal((await result).stopReason, "aborted");
	await guard.select("b");
	response.end(completed);
	assert.deepEqual(attempts, [["/backend-api/codex/responses", "A", true]]);
});
