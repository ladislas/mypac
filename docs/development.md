# Development guide

This guide covers contributor setup and repository maintenance. For package usage, start with the [README](../README.md).

## Prerequisites

The host substrate is Git, [Pi](https://github.com/earendil-works/pi), and [`mise`](https://mise.jdx.dev/). Host-provided Node.js or npm are not required; bootstrap installs the exact Node foundation (including its bundled npm) and uv through mise before running checkout npm commands.

On macOS, Homebrew may provide the host substrate:

```sh
brew install git mise
```

Configure [mise activation](https://mise.jdx.dev/cli/activate.html) or [mise shims](https://mise.jdx.dev/dev-tools/shims.html) persistently before bootstrap. This is a hard prerequisite; mypac verifies it and never edits shell startup files.

For a fresh machine, prefer Pi's standalone installer so installing Pi does not require Node:

```sh
curl -fsSL https://pi.dev/install.sh | sh
```

An existing npm-installed Pi remains supported.

## Repository setup

From a fresh clone, run:

```sh
./scripts/install.sh
```

The script sets `MISE_TASK_RUN_AUTO_INSTALL=false` before invoking `mise run bootstrap`, disabling mise task auto-install so checkout-local tools cannot be installed before bootstrap owns the phase ordering. Bootstrap then runs these fixed phases:

1. validate persistent mise integration and the single desired-state declaration;
2. reconcile the exact Node foundation (including bundled npm) and uv, then activate it in the bootstrap process;
3. verify Pi is available and report its installed and mypac-tested versions;
4. install checkout npm dependencies and checkout-local mise tools;
5. reconcile gh, Worktrunk, Headroom, and agent-browser applications;
6. reconcile Pi packages and register mypac;
7. refresh Git hooks, run agent-browser-owned browser setup, and perform final runtime verification.

Current mise behavior auto-trusts the active configuration for explicit `mise run` and `mise install` commands, so no separate pre-trust step is required.

Launch Pi with the local package loaded:

```sh
mise run pi
```

If Pi was already running when package files changed, use `/reload` or restart it.

### After a pull

Rerun `./scripts/install.sh` from the checkout. Unlike a direct `mise run bootstrap`, the wrapper prevents mise from trying to install repository tools before the foundation is ready. Reruns replace checkout `node_modules` via `npm ci` and refresh managed settings and hooks, not unrelated settings or tools. Removing a global declaration does not uninstall the component.

- **Missing module (such as `sh-ast`):** pulling a lockfile or running global sync does not install it. If bootstrap stopped, fix the first failing command and rerun the wrapper.
- **Global install failed:** check the reported specification against [the declaration](../.mise/global-environment) and the package manager error. Later phases may not have run.
- **Old or broken Headroom:** verification activates mise inside the task, not in the parent shell or an existing Pi process. In a fresh shell from your home directory, compare `type -a headroom` with `mise which headroom` and run `headroom --version`. A mise shim is valid. If the managed binary works but the shell selects an older copy, correct mise activation or PATH precedence and restart Pi.
- **Bad interpreter:** run `"$(mise which headroom)" --version` to test the managed executable directly. If the declared version itself is broken, mise may consider it installed. Reinstall just that tool with `mise install --force '<exact Headroom specification>'` (copy the entire quoted argument's contents from the declaration's third column, including extras and version), then rerun the wrapper. A working CLI does not establish [proxy health](integrations.md#headroom).

### Personal Code Mode preference

To enable native Code Mode in Pi 1.12.0 alongside direct tool calls, merge these keys into `~/.pi/agent/settings.json` (or `settings.json` under `$PI_CODING_AGENT_DIR` if set):

```json
{
  "defaultTools": ["+codemode"],
  "codemode": { "mode": "on" }
}
```

If you already set `defaultTools`, keep your other entries and ensure `+codemode` is applied instead of `-codemode`. Keep any other keys under `codemode`. This is a personal preference; mypac does not apply it for you.

Run `pi --tools -codemode` to opt out for one invocation. A trusted project's `.pi/settings.json` can modify the startup tool selection with `+`/`-` entries or replace it with a list of tool names.

When resuming with the default tool selection, Pi restores the tools recorded on the saved conversation's branch. If the branch has no system messages, Pi keeps the current startup selection instead. Changing `defaultTools` does not replace a recorded selection: use `--tools +codemode` or `--tools -codemode` when launching the resumed session to modify it, or pass plain tool names to `--tools` to replace it.

### Resuming sessions from before Ask and Review were removed

Ask's runtime read-only enforcement is gone. `/pac-llat` and requests to discuss without editing are instructions, not access controls. Old session files are not migrated. Pi restores tool changes recorded on the branch, not the last Ask toggle; if you stopped after toggling without another turn, it can restore the tool selection from before the toggle. Current package tools and MCP servers can also add tools on a default resume.

If a branch was in Ask mode, or you are unsure, resume with an explicit read-only selection **before sending a prompt**:

```sh
pi --session /path/to/session.jsonl --no-mcp --tools read
```

Use `--no-mcp --no-tools` instead for no tools at all. For an exited Ask branch where you want to restore the previous access, replace `read` with the exact comma-separated list you intend to allow (for example `read,grep` if that was your restriction), not `+` modifiers or the defaults. Reuse the explicit flags on later launches if the restriction still matters. Before proceeding, check the active tool count under `Pi tool definitions` in `/context` (one for `--tools read`, zero for `--no-tools`).

Hidden `[ASK MODE ACTIVE]` and `[ASK MODE ENDED]` guidance can still reach the model. On an exited branch, explicitly tell it that Ask was retired and give the current task, or use Pi's `/tree` to select a turn before Ask was enabled, without summarizing the old branch. Similarly, use `/tree` to return from a historical review branch to the original conversation; automatic return, summarization, and fix handoff are no longer available. Ask for review or fixes directly, and use `/pac-llat` for planning.

## Tooling

```sh
mise install                       # install checkout-local development tools
mise run deps                      # reconcile checkout-local Node dependencies
mise run --skip-tools sync         # reconcile global runtime state without pre-installing checkout tools
mise run hooks                     # install Git hooks
mise run lint                      # run repository linters
mise run lint:fix
mise run chatgpt-skills:export     # build and reference-validate upload-ready skill packages
npm run check:pi-compatibility     # verify pinned Pi versions, types, and behavior
```

From the checkout root, preview an [evaluation](evaluations.md) or show workflow setup help without running Pi or writing to GitHub:

```sh
npm run eval -- evaluations/mvp-smoke/manifest.json --dry-run
node scripts/pac-setup-workflows.ts --help
```

These tools are not installed as npm binaries. In Pi, use `/pac-setup-workflows` for workflow setup.

Global desired state lives in [`.mise/global-environment`](../.mise/global-environment). To upgrade a managed tool, change only its exact specification there, then run `mise run --skip-tools sync` and the repository tests. The Node declaration owns the Node artifact and its bundled npm; npm has no separate desired-state pin. Final verification checks that npm resolves from the same mise-managed Node installation without hard-coding a second npm version. Removing a declaration stops future reconciliation but does not uninstall an existing global component.

Ownership remains deliberately narrow:

```text
Homebrew/OS → Git, mise, Pi, shell/system software, optional system capabilities
mise        → Node (including bundled npm), uv, gh, Worktrunk, Headroom, agent-browser
Pi          → mypac, pi-agent-browser-native, pi-codex-search, pi-computer-use (disabled by default)
npm         → mypac checkout dependencies
mypac       → desired-state declaration and thin phase orchestration
```

Bootstrap does not run `wt config shell install` or edit shell files. Worktrunk shell integration is optional when invoking raw `wt` commands that must switch the parent shell's directory. It is unnecessary for mypac's `/pac-worktree` extension, which uses `--no-cd` and prints a recovery command for the requested Pi session mode if iTerm launch fails.

Bootstrap can activate newly installed tools only inside its own child process; it cannot prove how a future parent shell will initialize. After setup, test a fresh login shell from an unrelated repository:

```sh
acceptance_dir="$(mktemp -d)"
git -C "$acceptance_dir" init --quiet
(
  cd "$acceptance_dir"
  "$SHELL" -lic '
    set -e
    for command in node npm uv gh wt headroom agent-browser; do
      command -v "$command"
      "$command" --version
    done
  '
)
```

Each independently declared command must report its declared version; npm must resolve alongside the pinned Node installation and report the version bundled with that Node artifact. If resolution is wrong, fix mise activation or shim ordering in the user-owned shell configuration and start another fresh shell.

CI runs the Pi compatibility gate after `npm ci`, so its version, type, and behavior checks execute against a clean dependency installation. Run the same command locally before upgrading Pi dependencies.

## Pi upgrade checklist

Use this checklist whenever changing the pinned Pi version:

1. Record the old pin, target pin, and exact repository commit being audited.
2. List every intervening stable Pi release. Review each release changelog and inspect versioned documentation, types, examples, or source where the changelog does not establish impact.
3. Maintain a release ledger that classifies every release, including releases with no applicable mypac changes.
4. Map relevant changes to affected extensions, skills, prompts, themes, package metadata, and tests. Classify each response as migration, replacement, improvement, verification only, or not applicable.
5. Create capability-based implementation issues with explicit dependencies for the agreed work. Keep the upgrade branch pinned to exact Pi and TypeBox versions.
6. Install dependencies cleanly and run `npm run check:pi-compatibility`. Add focused regression coverage for every compatibility defect found.
7. Run focused manual checks for behavior that automation cannot approve: regular and fullscreen rendering, themes, overlays, scrolling, focus, resize, shortcuts, provider routing, notifications, reload, session replacement, trust, and shutdown.
8. Record the effective dependency versions, automated result, test environment, manual observations, follow-up issues, and exact implementation commit.
9. Compare the audited commit with current `main`. Review intervening changes and rerun affected automated or manual checks when runtime, dependency, configuration, or test behavior changed.
10. Obtain explicit human approval before merging or declaring the upgrade complete.

The Git hooks lint Markdown and YAML. They also reject merges or pushes to `main` when incoming commits contain `fixup!` subjects. Fix the reported problem rather than bypassing hooks.

## Repository resources

| Path | Contents |
| --- | --- |
| [`extensions/`](../extensions/) | Pi extension entry points and colocated helpers/tests |
| [`prompts/`](../prompts/) | Slash-command prompt templates |
| [`skills/`](../skills/) | Reusable task instructions and supporting references |
| [`personas/`](../personas/) | Persona prompt content loaded by the personas extension |
| [`themes/`](../themes/) | Pi theme definitions |
| [`shared/`](../shared/) | Instructions shared across repository sessions |

Read [`AGENTS.md`](../AGENTS.md) before changing the repository. Specialized authoring guidance lives in:

- [`pac-pi-extension`](../skills/pac-pi-extension/SKILL.md)
- [`pac-writing-for-agents`](../skills/pac-writing-for-agents/SKILL.md) for general agent-facing writing methodology and skill packaging/discovery checks
- [`pac-write-pi-prompts`](../skills/pac-write-pi-prompts/SKILL.md) for Pi slash-command frontmatter and the `$@`-at-the-end caching contract

Use the general methodology for skills, prompts, `AGENTS.md`, shared instructions, personas, and referenced documents. Keep policy with its existing owner; the Pi prompt skill adds mechanics rather than repeating writing rules.

## Git workflow

Keep `main` clean. Work on a branch named:

```text
<firstname>/<type>/<topic-more_info>
```

For new issue-backed work in mypac, use `<firstname>/<type>/<issue-number>`. Reuse existing legacy issue branches instead of renaming them; see [`AGENTS.md`](../AGENTS.md#branch-naming).

Commits use gitmoji subjects:

```text
<emoji> <type>(<scope>): <summary>
```

See [`pac-commit`](../skills/pac-commit/SKILL.md) for staging, commit splitting, and hook guidance. Explicit `/pac-lwot` invocation authorizes delivery of actionable GitHub-backed work through a verified PR by default: scoped commits, push of the working branch, and PR creation or update. The on-demand [`PR_DELIVERY.md`](../skills/pac-commit/PR_DELIVERY.md) procedure owns publication, existing-PR reuse, remote checks, and the canonical final-report format. Explicit narrower instructions and stronger repository restrictions still apply; merge and force-push are not authorized.

### Git and Worktrunk merge checks

After pulling this change, run `mise run hooks` to refresh hk and remove the obsolete `pre-merge-commit` registration. Review and approve the changed Worktrunk project hook when prompted. Prepare the checkout **where the checks run** with the pinned mise tools and `npm ci`. The merge check does not install dependencies.

- **Git** (including `git mmnoff` and manual `git merge --no-ff`): hk checks the message, then checks each incoming `HEAD..MERGE_HEAD` range on `main` and validates the merged checkout before committing. Ordinary commits, merges into other branches and Git fast-forwards do not run the task.
- **Worktrunk** (including `wt mmnoff`): the project hook runs in the rebased feature worktree. For a merge into `main`, it checks local `main..HEAD` before running the task. Other targets retain the existing task.

For either path into `main`, an incoming `fixup!` or an unreadable range stops the merge before the task starts.

Run `mise run pre-merge` from a prepared checkout to reproduce the validation task offline (not the incoming commit check). Every change gets Markdown and YAML lint, TypeScript checking, package contract, workflow routing and Pi schema tests, and two real Pi startup checks (load the checkout and reject a broken extension). Run just the startup checks with `npm test -- scripts/pi-runtime-smoke.test.mjs`.

**If a merge fails**, inspect `git status` first. For a pending Git merge, save any work you need, run `git merge --abort` on `main`, then switch back to the feature. Don't finish with a direct commit to protected `main`. For Worktrunk, stay in the feature worktree and check its rebased HEAD. Fix the failure or squash the reported fixups on the feature, refresh dependencies where needed and retry from a clean checkout with hooks enabled.

Both shortcuts can publish the feature before validation. Check the remote tip and reconcile unexpected changes before retrying. If repair rewrote published history, only the user may republish with an explicit lease against the recorded remote tip. The hook does not wait for CI. Confirm green PR checks cover the current head and base; main CI runs after publication.

**Before merging, run `mise run test` locally on the final tree** for any of the following:

- Conflict resolutions or a rebased combination not already verified together.
- macOS, worktree or uv behavior, account isolation or other security boundaries.
- Package or workflow resources (including prompts), bootstrap, hooks, dependencies or host changes.

After a lockfile change, refresh dependencies with `npm ci` before checking. Worktree setup does not repeat on rebase. For Pi host upgrades run `npm run check:pi-compatibility`, which includes the full suite.

The fast check does not exercise packed consumers: a prompt can lose multiline arguments and still pass. Ubuntu CI skips macOS launch recovery, zsh launch, both regular and fullscreen terminal tests, pinned Worktrunk and mise/uv fallback. The macOS bootstrap job does not run the Node suite. Run the full suite on a Mac for those paths; disposable Headroom TLS and LaunchAgent probes remain opt-in.

## Changelog

Record notable changes under `## [Unreleased]` in [`CHANGELOG.md`](../CHANGELOG.md). Keep entries concise and group them under headings such as `Added`, `Changed`, and `Fixed`.

See [`pac-changelog`](../skills/pac-changelog/SKILL.md) for the full workflow.

## Agent-assisted first-time setup

If Pi is already available elsewhere on the machine, this prompt can delegate repository onboarding while preserving existing global settings:

```text
Please set up the `mypac` repository on this machine.

Important:
- Ask for missing values before acting, especially the clone location and
  permission to install prerequisites.
- Stop and explain any authentication, permission, or missing-tool problem.

Tasks:
1. Confirm where to clone https://github.com/ladislas/mypac.git, then clone it.
2. Read README.md and follow the documented repository setup.
3. From the repository root, run ./scripts/install.sh.
4. Explain how to launch Pi with mise run pi.
5. Ask me to validate the package with /pac-hello-world.
6. Explain whether Pi must be reloaded or restarted.
7. Summarize changes, verification, and follow-up steps.

If mise is missing and I approve installation on macOS, use:
brew install mise
```
