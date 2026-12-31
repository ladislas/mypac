import { lazyStream, type Model, type Api, type Provider, type StreamOptions, type AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { AgentSession, VERSION, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { codexCatalog } from "../../lib/codex-guard.ts";
import type { openCodexAccounts } from "../../lib/codex-accounts.ts";

export type Accounts = ReturnType<typeof openCodexAccounts>;
export type Handle = ReturnType<Accounts["openSession"]>;
export const codex = "openai-codex";
export const recovery = "Open Pi interactively and run /codex select before submitting work";
export interface Gate {
	handle?: Handle;
	policyStore(): string | undefined;
	provider: Provider;
	interactive: boolean;
	blocked?: string;
	changed(): void;
	allowsOther(): boolean;
}
interface Boundary {
	session: AgentSession;
	gate?: Gate;
	ready?: () => boolean;
	ordinaryWork: number;
}

// Pi 1.12 omits these queues from pendingMessageCount and hasQueuedMessages.
// Read them live both before asking and immediately before committing a choice.
export function additionalIdle({ session, ordinaryWork }: Boundary) {
	return ordinaryWork === 0 && session["_promptPreflightCount"] === 0
		&& session["_pendingNextTurnMessages"].length === 0 && session["_pendingCustomMessages"].length === 0
		&& session["_deferredSettledActions"].length === 0 && !session.isBashRunning && !session.hasPendingBashMessages;
}

// Pi 1.12 supplies only a read-only manager to extensions. Capture the owning
// AgentSession before the first session_start callback (input is already too
// late for prompt preparation). Only tagged sessions get instance adapters.
// Jiti loads fresh modules on reload, but the live session survives.
const key = Symbol.for("mypac.codex.boundaries");
type ReadonlySessionManager = ExtensionContext["sessionManager"];
type Binding = AgentSession["bindExtensions"] & { [key]?: WeakMap<ReadonlySessionManager, Boundary> };
export function worktreePolicy(manager: ReadonlySessionManager, dispatch = false) {
	const bind: Binding = AgentSession.prototype.bindExtensions;
	const boundary = bind[key]?.get(manager);
	if (!boundary && process.env.MYPAC_MANAGED_CODEX !== "1") return null;
	const store = boundary?.gate?.policyStore();
	if (!store || (dispatch && !boundary?.ready?.())) {
		throw new Error("Managed Codex unavailable. Reopen Pi with the original profile and run /codex select.");
	}
	return store;
}

export function installBoundary() {
	const original: Binding = AgentSession.prototype.bindExtensions;
	if (original[key]) return original[key];
	const boundaries = new WeakMap<ReadonlySessionManager, Boundary>();
	const bind: Binding = async function (this: AgentSession, bindings) {
		const registered = this.modelRuntime.getRegisteredNativeProvider(codex);
		if (registered && "mypacHeadroomAllows" in registered && !boundaries.has(this.sessionManager)) {
			if (VERSION !== "1.12.0") throw new Error("Managed Codex requires Pi 1.12.0");
			const boundary = { session: this, ordinaryWork: 0 };
			boundaries.set(this.sessionManager, boundary);
			protect(boundary);
		}
		return original.call(this, bindings);
	};
	bind[key] = boundaries;
	AgentSession.prototype.bindExtensions = bind;
	return boundaries;
}

// Discoverable even before selection. No ambient login or raw provider calls:
// admitted streams use the guard's separate, immutable native registration.
export function catalog(allowsOther: () => boolean) {
	const deny = () => { throw new Error(recovery); };
	return {
		...codexCatalog(),
		auth: { apiKey: { name: "Managed Codex", check: async () => ({ type: "api_key" as const }), resolve: async () => undefined } },
		stream: deny, streamSimple: deny,
		mypacHeadroomAllows: (provider: string) => provider !== codex && allowsOther(),
	} satisfies Provider & { mypacHeadroomAllows(provider: string): boolean };
}

function protect(boundary: Boundary) {
	const { session } = boundary;
	const runtime = session.modelRuntime;
	function requireHandle() {
		const gate = boundary.gate;
		if (gate?.blocked || !gate?.handle) throw new Error(gate?.blocked || recovery);
		const status = runtime.getProviderAuthStatus(codex);
		if (status.source === "runtime" || runtime.getProvider(codex) !== gate.provider) {
			throw new Error("Remove Codex API key and provider overrides before managed use");
		}
		return gate.handle;
	}
	boundary.ready = () => session.model?.provider === codex && !!requireHandle().verified();
	function other(model: Model<Api> | undefined) {
		return model && model.provider !== codex && model.api !== "openai-codex-responses" && boundary.gate?.allowsOther();
	}
	async function run<T>(operation: () => Promise<T>) {
		if (other(session.model)) {
			boundary.ordinaryWork++;
			try { return await operation(); } finally { boundary.ordinaryWork--; }
		}
		const handle = requireHandle();
		if (session.model?.provider !== codex) throw new Error("Select an openai-codex model in this repository");
		const gate = boundary.gate;
		try {
			return await handle.run(operation);
		} catch (error) {
			gate?.changed();
			throw error;
		}
	}
	// Raw Agent entrypoints cannot reserve prompt preparation. Only an
	// admitted AgentSession operation may enter or continue a managed turn.
	const agent = session.agent;
	const agentPrompt = agent.prompt;
	const resume = agent.continue.bind(agent);
	agent.prompt = async (...args) => {
		if (!other(session.model)) requireHandle().requireAdmission();
		return Reflect.apply(agentPrompt, agent, args);
	};
	agent.continue = async () => {
		if (!other(session.model)) requireHandle().requireAdmission();
		return resume();
	};
	// Pi checks only streaming and compaction on reload, not independent
	// work. Hold the old selection until the replacement gate takes over.
	const reload = session.reload.bind(session);
	session.reload = async options => {
		const gate = boundary.gate;
		if (!additionalIdle(boundary)) throw new Error("Cannot establish Pi is idle");
		if (!gate?.handle || (!gate.handle.history().length && other(session.model))) return reload(options);
		return gate.handle.manage(() => reload(options));
	};
	const prompt = session.prompt.bind(session);
	session.prompt = (text, options) => {
		// Only the registered management command can run without admission.
		if (options?.expandPromptTemplates !== false && /^\/codex(?: |$)/.test(text) && session.extensionRunner.getCommand("codex")) {
			if (!boundary.gate?.interactive) return Promise.reject(new Error(boundary.gate?.blocked || recovery));
			return prompt(text, options);
		}
		return run(() => prompt(text, options));
	};
	for (const name of ["steer", "followUp", "sendUserMessage", "sendCustomMessage", "compact", "navigateTree", "summarizeForBugReport"] as const) {
		const operation = session[name].bind(session);
		Object.assign(session, { [name]: (...args: unknown[]) => run(() => Reflect.apply(operation, session, args)) });
	}
	// ModelRegistry.complete and ModelRuntime.complete(Simple) delegate here.
	// Keep the runtime's own auth and dispatch only for unbound other providers.
	function dispatch(model: Model<Api>, options: StreamOptions | undefined, start: (target: Pick<Handle["models"], "stream" | "streamSimple">) => AssistantMessageEventStream) {
		try {
			if (!other(model)) return start(requireHandle().models);
			const stream = start(original);
			boundary.ordinaryWork++;
			const finish = () => { boundary.ordinaryWork--; };
			void stream.result().then(finish, finish);
			return stream;
		} catch (error) {
			return lazyStream(model, async () => { throw error; }, undefined, options?.signal);
		}
	}
	const original = { stream: runtime.stream.bind(runtime), streamSimple: runtime.streamSimple.bind(runtime) };
	runtime.stream = (model, context, options) => dispatch(model, options, target => target.stream(model, context, options));
	runtime.streamSimple = (model, context, options) => dispatch(model, options, target => target.streamSimple(model, context, options));
	// Also cover image/classifier/deferred requests and direct auth queries.
	const auth = runtime.getAuth.bind(runtime);
	runtime.getAuth = async (target, options) => {
		if (!boundary.gate?.allowsOther()) return undefined;
		if (typeof target === "string") return target === codex ? undefined : auth(target, options);
		if (target.provider === codex || target.api === "openai-codex-responses") return undefined;
		return auth(target, options);
	};
}
