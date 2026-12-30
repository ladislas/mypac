import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionUIContext, SessionManager } from "@earendil-works/pi-coding-agent";
import type { Identity } from "./codex-accounts.ts";
import { openConversation, type Transition } from "./codex-conversation.ts";
import { createCodexGuard, type GuardDependencies } from "./codex-guard.ts";

export type SessionOptions = Pick<GuardDependencies, "fetch" | "other" | "additionalIdle"> & {
	session: GuardDependencies["session"] & { sessionManager: SessionManager };
	cwd(): string;
};

type Policy = Omit<Transition, keyof Identity | "source"> & {
	identity: Identity | null;
	source: "repository" | "global";
};
interface Accounts {
	root: string;
	db: DatabaseSync;
	policyFor(cwd: string): Policy;
	verify(identity: Identity): Promise<void>;
	identity(slot: string): Identity;
	slots(): { slot: string; name: string }[];
	resolve: GuardDependencies["resolve"];
}

type UI = Pick<ExtensionUIContext, "select">;

function transition(policy: Policy, identity: Identity): Transition {
	const { repository, repositoryRevision, revision } = policy;
	const { slot, accountId } = identity;
	return {
		repository, repositoryRevision, revision, slot, accountId,
		source: isDeepStrictEqual(policy.identity, { slot, accountId }) ? policy.source : "override",
	};
}

async function consent(accounts: Accounts, ui: UI | undefined, policy: Policy, current?: Transition, target?: string) {
	if (!ui) throw new Error("Confirm the Codex account interactively before submitting work");
	const names = new Map(accounts.slots().map(({ slot, name }) => [slot, name.replace(/\p{C}/gu, "")]));
	const label = (id?: Identity | null) => id ? `${names.get(id.slot) ?? "unknown"} (${id.accountId}, ${id.slot})` : "none";
	const choices = new Map<string, Identity>();
	const unavailable: string[] = [];
	function offer(action: string, id: Identity) {
		try {
			if (accounts.identity(id.slot).accountId === id.accountId) {
				choices.set(`${action} ${label(id)}`, id);
				return;
			}
		} catch { /* Missing or unusable login. */ }
		unavailable.push(`${label(id)} unavailable: restore the original login or select another account.`);
	}
	if (target !== undefined) {
		const proposed = target === "default" ? policy.identity : accounts.identity(target);
		if (!proposed) throw new Error("No Codex default; select a named account");
		offer(target === "default" ? "Return to default:" : "Switch to", proposed);
	} else {
		if (current) offer("Continue with", current);
		if (policy.identity) offer("Return to default:", policy.identity);
		if (!policy.identity || !choices.size) {
			for (const slot of names.keys()) {
				if (slot === current?.slot) continue;
				try { offer("Select", accounts.identity(slot)); } catch { /* Not signed in. */ }
			}
		}
	}
	if (!choices.size) throw new Error(unavailable.join("\n") || "Sign in to a named Codex account first");
	const title = [
		`Codex — this session only. ${policy.source === "repository" ? "Repository" : "Repository default: none. Global"} default: ${label(policy.identity)}`,
		`Current: ${label(current)}`, `Proposed: ${[...choices.values()].map(label).join(" or ")}`,
		"The chosen account may receive the existing conversation, summaries, tool results and project context.",
		"After cancellation, submitted proxy work may still complete or consume the original account's quota.",
		...unavailable,
	].join("\n");
	const answer = await ui.select(title, [...choices.keys(), "Cancel"]);
	return answer ? choices.get(answer) : undefined;
}

/** One handle per live AgentSession. Acquire before work, activate on open or
 * policy change, and close before replacing/reloading the session. */
export function openCodexSession(options: SessionOptions, accounts: Accounts) {
	const { session } = options;
	const manager = session.sessionManager;
	const conversation = openConversation(accounts.root, accounts.db, manager);
	let closed = false;

	function policyForSession() {
		conversation.validate();
		const policy = accounts.policyFor(options.cwd());
		if (session.sessionManager !== manager || (conversation.current && conversation.current.repository !== policy.repository)) {
			throw new Error("Codex session or repository changed; reopen the session");
		}
		return policy;
	}

	const { select, clear, ...guard } = createCodexGuard({
		...options, resolve: accounts.resolve,
		repository(admitting) {
			const policy = policyForSession();
			if (admitting && conversation.current?.repositoryRevision !== policy.repositoryRevision) {
				throw new Error("Repository default changed; confirm the Codex account with /codex select before resubmitting work");
			}
			return policy.source === "repository" ? `${policy.repository}:${policy.repositoryRevision}` : null;
		},
	});

	async function activate(ui?: UI, target?: string) {
		// Resume cancellation blocks traffic; cancelling a voluntary switch keeps
		// the old live authorization (subject to normal dispatch checks).
		if (target === undefined) clear();
		return select(async () => {
			const policy = policyForSession();
			const current = conversation.current;
			const leaf = manager.getLeafId();
			const needsConsent = target !== undefined || conversation.pending || (current
				? current.source === "override" || current.repositoryRevision !== policy.repositoryRevision
				: !policy.identity);
			const choice = needsConsent ? await consent(accounts, ui, policy, current, target) : current ?? policy.identity;
			if (!choice) return;
			await accounts.verify(choice);
			const next = needsConsent || !current ? transition(policy, choice) : current;
			return {
				...next,
				commit() {
					if (manager.getLeafId() !== leaf || !isDeepStrictEqual(policyForSession(), policy)) {
						throw new Error("Session or Codex policy changed during selection; try again");
					}
					if (conversation.pending || !isDeepStrictEqual(next, current)) conversation.save(next);
				},
			};
		});
	}

	// Quota is not model work. A switch may finish while this read is in flight.
	// Keep credentials private and discard the result on any selection change.
	async function usage() {
		const selected = guard.verified();
		if (!selected) return;
		const credential = accounts.resolve(selected.slot);
		if (credential?.accountId !== selected.accountId) return;
		const response = await options.fetch("https://chatgpt.com/backend-api/wham/usage", {
			headers: { Authorization: `Bearer ${credential.apiKey}`, "ChatGPT-Account-Id": selected.accountId, "User-Agent": "pi-agent" },
			redirect: "error", signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) return;
		const data = await response.json();
		if (selected === guard.verified() && (data.account_id === undefined || data.account_id === selected.accountId)) {
			return { rate_limit: data.rate_limit };
		}
	}

	return {
		...guard, usage,
		async manage(operation: () => Promise<void>) {
			await select(async () => { await operation(); return undefined; });
		},
		history: conversation.history,
		activate: (ui?: UI) => activate(ui),
		switchTo: (slot: string, ui: UI) => activate(ui, slot),
		retire() {
			// A lifecycle event can race a dialog or detached completion. Revoke
			// new admissions immediately, including callbacks held by the old UI.
			conversation.close();
			closed = true;
		},
		close() {
			if (closed) return;
			clear();
			conversation.close();
			closed = true;
		},
	};
}
