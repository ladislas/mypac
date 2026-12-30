import type { AuthInteraction } from "@earendil-works/pi-ai";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { Accounts } from "./boundary.ts";

function interaction(ui: ExtensionUIContext): AuthInteraction {
	return {
		async prompt(prompt) {
			const opts = { signal: prompt.signal };
			if (prompt.type === "select") {
				const label = await ui.select(prompt.message, prompt.options.map(option => option.label), opts);
				const item = prompt.options.find(option => option.label === label);
				if (item) return item.id;
			} else if (prompt.type !== "secret") {
				const value = await ui.input(prompt.message, prompt.placeholder, opts);
				if (value) return value;
			}
			throw new Error("Login cancelled");
		},
		notify(event) {
			if (event.type === "auth_url") ui.notify(`Open in your browser: ${event.url}`, "info");
			else if (event.type === "device_code") ui.notify(`Open ${event.verificationUri} and enter ${event.userCode}`, "info");
			else ui.notify(event.message, "info");
		},
	};
}

export const help = "/codex login NAME | logout NAME | list | repo NAME | global NAME | clear repo|global | select [NAME] | default | fork (writer conflict only)";

export async function manage(accounts: Accounts, cwd: string, ui: ExtensionUIContext, action: string, name: string) {
	const slots = accounts.slots();
	const slot = slots.find(item => item.name === name)?.slot;
	if (action === "list") {
		const policy = accounts.policyFor(cwd);
		const list = slots.map(item => {
			let login = "not signed in";
			try { login = accounts.identity(item.slot).accountId; } catch { /* Missing login. */ }
			return `${item.name} (${login})${policy.identity?.slot === item.slot ? ` — ${policy.source} default: ${policy.identity.accountId}` : ""}`;
		});
		ui.notify(list.join("\n") || help, "info");
		return;
	}
	if (action === "login" && name && !/\p{C}/u.test(name)) {
		if (slot && !await ui.confirm(`Replace login for ${name}?`, "A different identity will block existing defaults and sessions.")) return;
		const id = await accounts.login(slot ?? accounts.createSlot(name), interaction(ui));
		ui.notify(`Signed in as ${name} (${id.accountId}). Stop other Codex processes and use native /logout for ambient openai-codex before selection.`, "info");
		return;
	}
	if (action === "logout" && slot) {
		if (await ui.confirm(`Sign out ${name}?`, "Sessions and defaults using this account will be blocked.")) await accounts.logout(slot);
		return;
	}
	const scope = action === "clear" ? name : action;
	if ((scope !== "repo" && scope !== "global") || (!slot && action !== "clear")) throw new Error(help);
	const id = action === "clear" ? null : accounts.identity(slot!);
	const label = scope === "repo" ? `repository ${accounts.policyFor(cwd).repository} (all worktrees)` : "global";
	if (!await ui.confirm(`Change ${label} default?`, id ? `Use ${name} (${id.accountId}) for new sessions.` : "Remove this default.")) return;
	await accounts.setDefault(scope === "repo" ? cwd : null, id);
	ui.notify("Default updated. Use /codex select to confirm this session.", "info");
}
