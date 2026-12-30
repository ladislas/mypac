import { AsyncLocalStorage } from "node:async_hooks";
import { createModels, lazyStream, type Api, type AssistantMessageEventStream, type Model, type Models, type Provider, type StreamOptions } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

// Pi embeds providers/all for extensions, not the individual provider modules.
export const codexCatalog = () => builtinProviders().find(provider => provider.id === "openai-codex") as Provider<"openai-codex-responses">;

type Dispatch = Pick<Models, "stream" | "streamSimple" | "complete" | "completeSimple">;

export interface GuardDependencies {
	session: Pick<AgentSession, "isIdle" | "isRetrying" | "pendingMessageCount"> & {
		agent: Pick<AgentSession["agent"], "hasQueuedMessages">;
	};
	additionalIdle?(): boolean;
	other?: Pick<Models, "stream" | "streamSimple">;
	// Stable repository + policy revision, or null for an unbound session.
	repository(admitting?: boolean): string | null;
	resolve(slot: string): { accountId: string; apiKey: string } | undefined;
	fetch: typeof fetch;
}

type Selection = Readonly<{ slot: string; accountId: string; repository: string | null; generation: number }>;
type Work = { selection: Selection; active: boolean; signal?: AbortSignal; parent?: Work };

// A detached stream can finish, but cannot outlive its admission for new attempts.
function live(work: Work | undefined): work is Work {
	return !!work?.active && !work.signal?.aborted && (!work.parent || live(work.parent));
}

function checkHeaders(names: Iterable<string>, source: "caller" | "native") {
	for (const name of names) {
		if (/^(proxy-authorization|host|cookie|x-api-key|openai-organization|openai-project)$/i.test(name)
			|| (source === "caller" && /^(authorization|chatgpt-account-id)$/i.test(name))) {
			throw new Error("Managed Codex does not accept caller identity headers");
		}
	}
}

/** Opt-in Pi boundary. Wrap the entire operation (including prompt preparation,
 * tools and backoff) in run, not just the final model call. Uncovered calls fail closed. */
export function createCodexGuard(deps: GuardDependencies) {
	const native = codexCatalog();
	const scope = new AsyncLocalStorage<Work>();
	let current: Selection | undefined;
	let generation = 0;
	let selecting = false;
	let busy = 0;

	function requireIdle() {
		const { session } = deps;
		if (busy || session.isIdle !== true || session.isRetrying !== false || session.pendingMessageCount !== 0
			|| session.agent?.hasQueuedMessages?.() !== false || (deps.additionalIdle && deps.additionalIdle() !== true)) {
			throw new Error("Cannot establish Pi is idle");
		}
	}

	// Keep consent and async authentication inside the reservation. Commit synchronously
	// after the final idle/identity checks, before publishing a new generation.
	type Prepared = { slot: string; accountId: string; commit(): void };
	async function select(choice: string | (() => Promise<string | Prepared | undefined>)) {
		if (selecting || scope.getStore()) throw new Error("Selection unavailable during managed work");
		selecting = true;
		try {
			requireIdle();
			const repository = deps.repository();
			const result = typeof choice === "string" ? choice : await choice();
			if (result === undefined) return false;
			const slot = typeof result === "string" ? result : result.slot;
			const credential = deps.resolve(slot);
			requireIdle();
			if (!slot || !credential?.accountId || !credential.apiKey || (!repository && repository !== null) || repository !== deps.repository()) {
				throw new Error("Invalid Codex selection");
			}
			if (typeof result !== "string") {
				if (result.accountId !== credential.accountId) throw new Error("Codex identity changed");
				result.commit();
			}
			current = Object.freeze({ slot, accountId: credential.accountId, repository, generation: ++generation });
			return true;
		} finally {
			selecting = false;
		}
	}

	function validate(work: Work | undefined) {
		if (!live(work) || selecting || work.selection.generation !== current?.generation || current.repository !== deps.repository(true)) {
			throw new Error("Missing or stale Codex admission; resubmit deliberately");
		}
		const credential = deps.resolve(current.slot);
		if (!credential?.apiKey || credential.accountId !== current.accountId) throw new Error("Codex identity changed");
		return credential.apiKey;
	}

	function reserve(signal?: AbortSignal): Work {
		if (selecting || !current) throw new Error("Select a Codex account before submitting work");
		const parent = scope.getStore();
		const inherited = parent?.signal;
		if (inherited && inherited !== signal) signal = signal ? AbortSignal.any([inherited, signal]) : inherited;
		signal?.throwIfAborted();
		const work = { selection: parent?.selection ?? current, active: true, signal, parent };
		validate(work);
		busy++;
		return work;
	}

	function release(work: Work) {
		work.active = false;
		busy--;
	}

	// Event emitters need explicit binding: unlike promises they run in the
	// emitter's context, which may already belong to another selection.
	function bind<T extends unknown[]>(callback: (...args: T) => void) {
		const work = scope.getStore();
		if (!work) throw new Error("Bind events inside managed work");
		return (...args: T) => {
			if (live(work) && work.selection === current) scope.run(work, callback, ...args);
		};
	}

	async function run<T>(operation: () => Promise<T>): Promise<T> {
		const work = reserve();
		try {
			return await scope.run(work, operation);
		} finally {
			release(work);
		}
	}

	function optionsFor(model: Model<"openai-codex-responses">, options: StreamOptions = {}) {
		const work = scope.getStore();
		const apiKey = validate(work);
		if (model.provider !== native.id || model.api !== "openai-codex-responses" || model.baseUrl !== native.baseUrl
			|| options.fetch || options.disableContinuation || (options.apiKey !== undefined && options.apiKey !== apiKey)) {
			throw new Error("Invalid managed Codex route or credential");
		}
		checkHeaders(Object.keys(model.headers ?? {}), "caller");
		checkHeaders(Object.keys(options.headers ?? {}), "caller");
		const guardedFetch: typeof fetch = async (url, init) => {
			// Pi builds SSE headers after onPayload. Validate and send the same snapshot.
			const headers = new Headers(init?.headers);
			try {
				checkHeaders(headers.keys(), "native");
				if (url !== `${native.baseUrl}/codex/responses` || headers.get("authorization") !== `Bearer ${apiKey}`
					|| headers.get("chatgpt-account-id") !== work?.selection.accountId || validate(work) !== apiKey) {
					throw new Error("Invalid Codex attempt");
				}
			} catch {
				// Pi retries network failures, but must not retry a policy denial.
				throw new DOMException("Invalid Codex attempt", "AbortError");
			}
			init?.signal?.throwIfAborted();
			return deps.fetch(url, { ...init, headers, redirect: "error" });
		};
		return { ...options, apiKey, signal: work?.signal, transport: "sse" as const, fetch: guardedFetch };
	}

	// Cancellation revokes callbacks immediately, but even a detached registry
	// stream must keep selection locked until Pi reports its terminal result.
	function track(signal: AbortSignal | undefined, start: () => AssistantMessageEventStream) {
		const work = reserve(signal);
		try {
			const stream = scope.run(work, start);
			// Register before returning: lazyStream's onResult fires after result() resolves.
			const finish = release.bind(null, work);
			void stream.result().then(finish, finish);
			return stream;
		} catch (error) {
			release(work);
			throw error;
		}
	}

	function registryStream(signal: AbortSignal | undefined, start: () => AssistantMessageEventStream) {
		if (!scope.getStore()) throw new Error("Missing Codex admission");
		return track(signal, start);
	}

	const provider: typeof native & { mypacHeadroomAllows(provider: string): boolean } = {
		...native,
		mypacHeadroomAllows: provider => provider !== native.id && deps.repository() === null,
		auth: { apiKey: {
			name: "Managed Codex",
			check: async () => ({ type: "api_key" }),
			resolve: async ({ credential }) => {
				const work = scope.getStore();
				if (!work || credential) return undefined;
				return { auth: { apiKey: validate(work) } };
			},
		} },
		stream: (model, context, options) => registryStream(options?.signal, () =>
			native.stream<"openai-codex-responses">(model, context, optionsFor(model, options))),
		streamSimple: (model, context, options) => registryStream(options?.signal, () =>
			native.streamSimple(model, context, optionsFor(model, options))),
	};
	// Keep managed dispatch separate from mutable provider overrides and ambient auth.
	const direct = createModels();
	direct.setProvider(provider);
	function dispatch(model: Model<Api>, start: (target: Pick<Models, "stream" | "streamSimple">) => AssistantMessageEventStream, signal?: AbortSignal) {
		try {
			return track(signal, () => {
				if (model.provider === native.id) return start(direct);
				if (!deps.other || !provider.mypacHeadroomAllows(model.provider) || model.api === "openai-codex-responses") {
					throw new Error("Denied managed provider route");
				}
				return start(deps.other);
			});
		} catch (error) {
			return lazyStream(model, async () => { throw error; }, undefined, signal);
		}
	}
	const models: Dispatch = {
		stream: (model, context, options) => dispatch(model, target => target.stream(model, context, options), options?.signal),
		streamSimple: (model, context, options) => dispatch(model, target => target.streamSimple(model, context, options), options?.signal),
		complete: (model, context, options) => models.stream(model, context, options).result(),
		completeSimple: (model, context, options) => models.streamSimple(model, context, options).result(),
	};
	function clear() {
		if (selecting || scope.getStore()) throw new Error("Selection unavailable during managed work");
		requireIdle();
		current = undefined;
	}
	function requireAdmission() {
		validate(scope.getStore());
	}
	function verified() {
		if (!current || selecting) return;
		validate({ selection: current, active: true });
		return current;
	}
	return { provider, models, select, run, bind, clear, verified, requireAdmission };
}
