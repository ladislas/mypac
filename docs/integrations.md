# Integrations

## Azure provider configuration (Pi 1.1.0)

If you configure Azure models outside this repository, change the provider ID `azure-openai-responses` to `azure` in your own `auth.json`, `models.json`, or `settings.json` entries, and update custom imports of the provider export path accordingly. The API ID `azure-openai-responses` and `AZURE_OPENAI_*` environment variable names are unchanged. This upgrade does not modify private configuration or credentials.

## Managed Codex accounts (opt-in)

Use this only with Pi 1.12.0, mypac extensions enabled, and a Git checkout. Set `MYPAC_MANAGED_CODEX=1` in your own shell for **each** managed Pi process. The default is off. Don't put credentials or account policy in the repository.

### Sign in and migrate

1. Start a fresh TUI with `MYPAC_MANAGED_CODEX=1 pi --provider openai-codex --model gpt-6-luna`. A blocked account before setup is expected. Don't submit work yet.
2. Run `/codex login Work` and, if needed, `/codex login Personal`. Choose Pi's browser or device-code sign-in for each. Check the identities with `/codex list`. Each slot has a private native Pi store under the agent directory's `codex-accounts/`. Never copy tokens, symlink auth files, or export a bearer.
3. Quit and stop other Codex processes before removing an old ambient Pi login. In ordinary Pi use native `/logout` for **openai-codex only**. Leave other providers alone. Restart with the opt-in. Managed verification and dispatch refuse an ambient Codex entry or unreadable Pi auth file; don't use ordinary `/login` to repair a named slot.
4. Set `/codex repo Work` for this repository and its linked worktrees. Optionally set `/codex global Personal` for unbound repositories. Separate clones are independent. Use `/codex clear repo` or `/codex clear global` to remove a default. Run `/codex select` to activate or revalidate this session.

### Switch and recover

- Check the footer for the selected name, override, pending or blocked state and matching quota. A missing quota is not a reason to switch. In a bound repository select an `openai-codex` model; other provider routes are denied.
- While idle, use `/codex select Personal` for this conversation only or `/codex default` to return. Review the disclosure before sharing existing context. Finish or clear queued work first. Neither a switch nor quota exhaustion replays a prompt.
- On override resume, fork or reload, confirm again. Cancel leaves the saved choice intact and blocks work. After a repository default change, use `/codex select` to review the choices before resubmitting. A global default change does not move a live session.
- For an expired login, try `/codex select` for native refresh. For a revoked login, sign in again to the **original identity**. `/codex logout NAME` signs out only that slot. A different identity does not inherit the previous identity's authorization. Restore missing original state or start a fresh session for unknown or legacy history. Never delete writer locks.
- If another window owns the conversation, close that writer and reopen the session, or run `/codex fork` in the blocked TUI. Confirm the copy, then review any inherited account override separately. Cancelling account consent leaves the fork blocked and the original unchanged. Print, JSON and RPC cannot create the fork for you.

### Coverage and limits

Print, JSON and RPC can use an already authorized default but do not grant consent. If asked to select an account, open the repository in the TUI. A saved override still needs interactive confirmation each time it is reopened. [Evaluation children](evaluations.md) are not managed clients.

For SDK use, set the same environment and agent directory, load mypac with `createAgentSessionServices`, create a fresh runtime per session via `createAgentSessionFromServices`, and await `session.bindExtensions({ mode: "print" })` before work. Check extension diagnostics and the managed native provider registration. Use `session.prompt`, the session model registry or its model runtime for independent completions. Emit `session_shutdown` before disposal. The pinned adapter reserves Pi work before prompt preparation. Raw agents, standalone pi-ai clients, custom streams and extension-suppressed runs are not supported entrypoints or a security boundary for arbitrary code.

Managed Codex uses **guarded direct SSE**, even with external Headroom, until proxy identity, account continuity and compression are proven. No managed WebSockets, cache warming, or proxy fallback. Remove Codex model/provider overrides and inline API keys. Compaction and summaries use the same guarded route. Ordinary eligible providers can still use Headroom.

## Headroom

The [`headroom`](../extensions/headroom/) extension can route supported Pi providers through a local [Headroom](https://github.com/chopratejas/headroom) context-optimization proxy.

### Install

`./scripts/install.sh` and `mise run --skip-tools sync` install the exact Headroom specification declared in [`.mise/global-environment`](../.mise/global-environment) through mise's pipx backend. The backend uses the globally declared `uv` installation, so no separate Headroom installation step is required. The specification retains `[all]` and explicitly selects Python 3.13 through `uvx_args=--python=3.13`; uv downloads a compatible interpreter when needed rather than using an unsupported ambient Python such as 3.15.

The managed version is [Headroom 0.47.0](https://github.com/headroomlabs-ai/headroom/releases/tag/v0.47.0). The `all` extra excludes PyTorch, which mypac does not need for proxy use.

### Use from Pi

On macOS, the first permitted wrap starts one per-user LaunchAgent in the GUI login domain. It listens on 127.0.0.1 with one worker. Closing Pi, including the last window, leaves the service running. The plist lives outside login discovery, so the first permitted wrap after login loads it again.

| Command | Effect |
| --- | --- |
| `/headroom wrap` | Start or join the verified service and route eligible providers in this window. Only this explicit managed command can restore a deliberately disabled service. |
| `/headroom stop` | Turn off routing in this window, including through reload and session changes. Leave the service, other windows and global settings alone. |
| `/headroom stop --shared` | Disable the shared job, unload it and wait for it to disappear. Independent external routes stay selected. Coordinate with other users of the proxy first. |
| `/headroom wrap --external --port 9876` | Route through a trusted, already running loopback proxy without starting, configuring or stopping it. This is the only wrap option without a usable macOS GUI launchd domain. |
| `/headroom status` | Inspect the shared service, local route and provider coverage without starting or reconfiguring anything. A healthy service does not mean this model uses it. |

The first successful managed configuration wins. Defaults are port 8787, token mode and the absolute executable resolved by `mise which headroom`. Omitted settings inherit the saved definition. `--port`, `--mode token|cache` and `--bin /absolute/path/to/headroom` override `HEADROOM_PORT`, `HEADROOM_MODE` and `HEADROOM_BIN`. Set `HEADROOM_EXCLUDE_TOOLS` to a comma-separated list for additional exclusions. Explicit differences, including effective exclusions, require a shared stop first.

Status counters include **all clients** of the selected service. The footer shows shared counter changes since the local baseline, not savings attributable to this session. A pending switch requires model reselection. Bypassed models do not use Headroom.

### Optional TUI auto-start

Merge the following key into `~/.pi/agent/settings.json` without replacing other settings:

```json
{
  "headroom": {
    "enabled": true
  }
}
```

When `enabled` is absent or `false`, Headroom does not start automatically. Manual `/headroom` commands remain available.

Ordinary Codex sends Headroom an `x-headroom-project-id` derived from the SHA-256 digest of Pi's working directory. Without project identity, 0.47.0 can pass eligible results through without compression. The digest is stable per directory, not an isolation boundary. Only wrap trusted proxies.

Routed Codex keeps HTTP/SSE to avoid the [WebSocket tool identity problem](https://github.com/ladislas/mypac/issues/560). The managed service always excludes `bash` from lossy compression and keeps normal retries. Configure the exclusion yourself for external proxies. A native account guard retains ownership: managed Codex stays on guarded direct SSE even after external wrap. Service health does not prove which connection receives credentials.

### Codex transport validation

**Managed Codex still bypasses Headroom.** Account isolation and transport verification remain separate work in [#613](https://github.com/ladislas/mypac/issues/613). [#608](https://github.com/ladislas/mypac/issues/608) separately needs native disablement and restoration checks across login in a disposable macOS account or VM.

Reproduce on macOS with the pinned Pi 1.12.0 and mise Headroom 0.47.0 installation. Run these separately; neither enables managed routing.

```sh
PAC_HEADROOM_PROBE=1 node --test extensions/headroom/launch-agent.test.mjs
PAC_CODEX_TRANSPORT_PROBE=1 node --test --test-name-pattern='disposable Headroom' extensions/codex/codex.test.mjs
```

- **Receiver:** The disposable LaunchAgent probe matches the accepted TCP socket's reverse address and port pair to the approved PID with `lsof`, rechecks the controller generation, then writes synthetic headers on that same socket. It rejected stale generations after restart. A replacement listener got zero bytes even with a cached positive inspection. This is a test-only experiment, not permission to pass a verified URL to a separate fetch.
- **Cancellation:** The second probe substitutes a sandboxed child and local TLS upstream after Pi's direct-route checks. After a 429, cancellation and confirmed switch, the upstream saw Work → Personal → Work. Only Headroom retried. The retry preserved Work's credentials, body and destination. Its delayed tool call did not start Pi work or change the session. Interrupted streams failed without route fallback.
- **Ordinary recovery:** With synthetic credentials and a local TLS upstream, Pi 1.12.0 supplied a session ID but no project ID by default. On 0.46.0 the 1,200-line inventory log shrank from 106,878 to 718 UTF-8 bytes but a retrieval call reached Pi unresolved. On 0.47.0 without project identity all 106,878 bytes passed through. With the workspace ID, the upstream received 718 bytes including the error, advertised retrieval and received the byte-exact original in the SSE continuation. Pi finished normally. Neither upstream request included the project or working-directory header. These are output bytes, not token or billing measurements.

### Migration, recovery and removal

- **Occupied port:** Pi no longer adopts listeners. Identify the owner with `lsof -nP -iTCP:8787 -sTCP:LISTEN`. Retire a legacy Pi proxy through its original owner, choose another free port or explicitly select a trusted external proxy. Do not kill unknown processes or delete another job's files.
- **Upgrade mise-managed Headroom:** Run `./scripts/install.sh` from mypac, restart Pi, coordinate with other windows, then run `/headroom stop --shared` followed by `/headroom wrap`. Check `/headroom status`. Only the explicit restart picks up the new mise executable. Sync does not replace a running service.
- **Return to mise:** Older definitions cannot distinguish an automatic lookup from a custom path, so they keep their saved path. If you want mise to manage it (including if you copied a mise path manually), remove any `HEADROOM_BIN` override before restarting Pi and use `/headroom wrap --bin headroom` once after the shared stop. Future upgrades use plain `/headroom wrap`. Absolute paths from `--bin` or `HEADROOM_BIN` stay pinned.
- **Failed restart:** If lookup fails, the service stays disabled. Check `mise which headroom` from your home directory, repair the installation and retry the wrap. If startup rollback is incomplete, inspect the reported failure and restore the old executable before retrying.
- **Crash or disablement:** launchd restarts crashed jobs. Pi withdraws stale managed routes on verification and checks the replacement before reuse. No interrupted request is replayed by the supervisor. Check status and retry wrapping if needed. If unload was incomplete, repeat the shared stop before restoring. Native disablement blocks auto-start, including after login; turning off TUI auto-start alone does not unload the job.
- **Uninstall:** Set `headroom.enabled` to false, run `/headroom stop --shared` and confirm successful unload before removing the extension. Verify `launchctl print gui/$(id -u)/dev.ladislas.mypac.headroom` reports the service missing in the correct GUI domain. Remove only the confirmed mypac definition at `~/Library/Application Support/mypac/headroom/dev.ladislas.mypac.headroom.plist` and review any remaining service data before deleting it. The native disabled override remains until explicit managed wrap. Leave unrelated jobs and external proxies alone.

See the [upstream Headroom documentation](https://headroom-docs.vercel.app/docs) for provider support and detailed usage.

## Desktop computer use

The upstream [`pi-computer-use`](https://github.com/injaneity/pi-computer-use) Pi package can inspect and control visible macOS applications when APIs, CLI commands, filesystem access, and other structured tools are insufficient.

`./scripts/install.sh` and `mise run --skip-tools sync` install the pinned package and its per-user macOS helper, but keep the extension disabled in normal Pi sessions. Opt in for one new session by loading the already-installed package explicitly:

```sh
PI_COMPUTER_USE_BROWSER_USE=0 pi -e "$HOME/.pi/agent/npm/node_modules/@injaneity/pi-computer-use"
```

The environment setting prevents computer use from controlling known browser windows. Omit it only when desktop-level browser interaction is specifically required. For normal browser automation, use `agent-browser` instead.

On the first interactive opt-in session, follow the setup flow and grant **Accessibility** and **Screen Recording** (called **Screen & System Audio Recording** on newer macOS versions) to:

```text
~/Applications/pi-computer-use.app
```

Enable both System Settings toggles, then choose **Recheck** in Pi. The helper requires macOS 14 or newer. Run `/computer-use` to inspect the active upstream configuration. See the [upstream troubleshooting guide](https://github.com/injaneity/pi-computer-use/blob/main/docs/troubleshooting.md) if the helper or permissions are not detected.

Use desktop computer use for native applications and visual verification only after preferring more reliable structured tools. Installing it does not replace or alter browser automation.

## Browser automation

The [`pi-agent-browser-native`](https://github.com/fitchmultz/pi-agent-browser-native) package exposes the external [`agent-browser`](https://agent-browser.dev/) runtime as a native Pi tool.

`./scripts/install.sh` and `mise run --skip-tools sync` manage the complete required setup:

- mise installs the declared `agent-browser` version globally;
- `agent-browser install` provisions or repairs its Chrome for Testing payload;
- the pinned extension CLI sets `browser.mode` to `ephemeral` before Pi installs the extension globally; and
- the pinned upstream one-off doctor verifies compatibility.

Screenshots created without an explicit output path are stored in `$HOME/dev/agent-browser/screenshots`. Sync creates this directory and persists it as `AGENT_BROWSER_SCREENSHOT_DIR` through mise's global environment. Large text results can be truncated inline. Read the full file at `details.outputPath` and treat it as sensitive; temporary files can outlive the session.

### Upgrading from 0.34.0 / 0.5.0

Run `mise run --skip-tools sync` and restart Pi. The new pair (`agent-browser` 0.45.1 and `pi-agent-browser-native` 0.9.101) supports the pinned Node 26.15.1 and Pi 1.12.0. Use `agent_browser` with CLI tokens in `args` and optional `stdin` (including for `batch`), not the old `job`, `script`, QA, or Electron inputs.

Upstream now shares logins across tabs in a persistent profile by default. Each sync resets the global mode in `~/.pi/config/pi-agent-browser-native/config.json` to `ephemeral`, including for shims-only setups. Trusted project settings, explicit configuration and `PI_AGENT_BROWSER_MODE` can override the global setting.

Neither `ephemeral` nor `sessionMode: "fresh"` guarantees sign-out. User-level `~/.agent-browser/config.json` or environment settings can load authentication on an ordinary or fresh launch. The extension no longer blocks access to another checkout’s managed sessions or saved state, including pre-upgrade snapshots. Private-by-default enforcement is deferred to [#686](https://github.com/ladislas/mypac/issues/686).

- Require explicit user approval before deliberately using an authenticated or persistent profile, saved state, another session, or a desktop browser. If unexpected authentication appears, stop and ask before continuing.
- For approved persistence, sign in yourself with `/browser-auth --profile work <url>` and pass `profile: "work"` on each relevant call. Sessions selecting that name share login state. Use separate names for separate accounts, never a live desktop profile.
- `agent_browser_web_search` is optional and separate from Codex search. Existing Exa or Brave credentials (including `EXA_API_KEY` or `BRAVE_API_KEY`) can enable it automatically. Set `webSearch.enabled` to `false` to disable it. Provider requests may incur charges. Sync adds no provider credentials or optional tools such as `ffmpeg`.

## ChatGPT Agent Skills

mypac exports five runtime-neutral workflows—`pac-deep-read`, `pac-grill-me`, `pac-zoom-out`, `pac-explore`, and `pac-slidedeck`—as individual Agent Skills while keeping each canonical `skills/<name>/SKILL.md` as the source of truth.

Build upload-ready archives through the maintainer-facing mise workflow:

```sh
mise run chatgpt-skills:export
```

The task reconciles checkout-local Node dependencies, validates the allowlist and portable content, writes deterministic archives to `dist/chatgpt-skills/packages/`, and validates every archive with the pinned Agent Skills reference implementation. A successful export is ready to upload. Upload each `<skill-name>.zip` individually through ChatGPT's skill settings; the aggregate directory is only local build output, not a bulk installer.

The task handles checkout dependencies automatically. The reference check requires `uvx`. The reference implementation is supplementary; the exporter's stricter validation remains authoritative for mypac portability rules.
