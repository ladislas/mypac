import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ConversationInUse, UnmanagedTranscript } from "../../lib/codex-conversation.ts";
import { openCodexAccounts } from "../../lib/codex-accounts.ts";
import { additionalIdle, catalog, codex, installBoundary, recovery, type Accounts, type Gate } from "./boundary.ts";
import { help, manage } from "./commands.ts";

export default function (pi: ExtensionAPI) {
	if (process.env.MYPAC_MANAGED_CODEX !== "1") return;
	const boundaries = installBoundary();
	let accounts: Accounts | undefined;
	let cwd: string;
	let pending = true;
	let retired = false;
	let ordinaryOnly = false;
	let conflict: ConversationInUse | undefined;
	const provider = { ...catalog(() => gate.allowsOther()), mypacCodexState: state };
	const gate: Gate = {
		provider, interactive: false,
		blocked: recovery,
		policyStore: () => pending || retired ? undefined : accounts?.policyStore(),
		changed() { if (!retired) pi.events.emit("mypac:codex-changed", undefined); },
		allowsOther() {
			if (retired || pending || (gate.blocked && !ordinaryOnly) || !accounts) return false;
			const policy = accounts.policyFor(cwd);
			const previous = gate.handle?.history().at(-1);
			return policy.source === "global" && (!previous || (previous.repository === policy.repository
				&& previous.repositoryRevision === policy.repositoryRevision));
		},
	};
	function state() {
		if (pending) return { label: "pending" };
		const handle = gate.handle;
		try {
			if (retired) return { label: "blocked" };
			const current = handle?.verified();
			if (handle && current && !gate.blocked) {
				const name = accounts?.slots().find(item => item.slot === current.slot)?.name;
				const override = handle.history().at(-1)?.source === "override";
				return { label: `${name ?? current.accountId}${override ? " (override)" : ""}`, usage: handle.usage };
			}
		} catch { /* No stale label or ambient fallback on identity/policy failure. */ }
		return { label: "blocked" };
	}
	pi.registerProvider(provider);
	pi.on("cache_warming_decision", (_event, ctx) => {
		if (ctx.model?.provider === codex || !gate.allowsOther()) return { action: "stop" };
	});

	async function activate(ctx: ExtensionContext, target?: string) {
		const handle = gate.handle;
		if (!handle) throw new Error(gate.blocked || recovery);
		const ui = ctx.mode === "tui" ? ctx.ui : undefined;
		try {
			if (target && ui) await handle.switchTo(target, ui);
			else await handle.activate(ui);
		} finally {
			gate.blocked = handle.verified() ? undefined : recovery;
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		const boundary = boundaries.get(ctx.sessionManager);
		if (!boundary) throw new Error("Managed Codex requires Pi 1.12.0 AgentSession.bindExtensions");
		boundary.gate = gate;
		gate.interactive = ctx.mode === "tui";
		cwd = ctx.cwd;
		try {
			accounts = openCodexAccounts();
			const { session } = boundary;
			gate.handle = accounts.openSession({ session, cwd: () => cwd, fetch, additionalIdle: () => additionalIdle(boundary) });
			if (ctx.model?.provider !== codex && accounts.policyFor(cwd).source === "global" && !gate.handle.history().length) {
				gate.blocked = undefined;
				return;
			}
			await activate(ctx);
		} catch (error) {
			if (error instanceof ConversationInUse) {
				conflict = error;
				gate.blocked = "Conversation already has a writer. Close the other writer and reopen this session, or run /codex fork in the TUI to work on a separate copy.";
				if (ctx.mode === "tui") ctx.ui.notify(gate.blocked, "warning");
				return;
			}
			ordinaryOnly = error instanceof UnmanagedTranscript && ctx.model?.provider !== codex;
			gate.blocked = `${(error as Error).message}. ${recovery}`;
			if (ordinaryOnly && accounts?.policyFor(cwd).source === "global") return;
			if (ctx.mode === "tui") ctx.ui.notify(gate.blocked, "warning");
		} finally {
			pending = false;
			gate.changed();
		}
	});
	pi.registerCommand("codex", {
		description: help,
		async handler(args, ctx) {
			if (ctx.mode !== "tui" || pending || !accounts) throw new Error(gate.blocked || recovery);
			if (conflict && args.trim() === "fork") {
				pending = true;
				try {
					const confirmed = await ctx.ui.confirm("Fork this conversation?",
						"Copy the saved transcript to a separate session. The original stays open in the other window.");
					if (!confirmed || retired) return;
					const file = conflict.fork().getSessionFile();
					if (!file) throw new Error("Could not create a saved fork");
					// Normal replacement acquires its own writer and checks inherited consent.
					const result = await ctx.switchSession(file);
					if (result.cancelled) ctx.ui.notify(`Switch cancelled. Resume the saved fork at ${file}`, "warning");
				} finally {
					pending = false;
				}
				return;
			}
			if (!gate.handle) throw new Error(gate.blocked || recovery);
			const [action, ...rest] = args.trim().split(/\s+/);
			const name = rest.join(" ");
			pending = true;
			gate.changed();
			try {
				if (action === "select" || action === "default") {
					const target = action === "default" ? "default" : accounts.slots().find(item => item.name === name)?.slot;
					if (name && !target) throw new Error(help);
					await activate(ctx, target);
				} else {
					const store = accounts;
					await gate.handle.manage(() => manage(store, cwd, ctx.ui, action, name));
				}
			} finally {
				pending = false;
				gate.changed();
			}
		},
	});
	pi.on("session_shutdown", (_event, ctx) => {
		retired = true;
		const boundary = boundaries.get(ctx.sessionManager);
		if (boundary?.gate === gate) boundary.gate = undefined;
		gate.blocked = recovery;
		gate.handle?.retire();
		accounts?.close();
	});
}
