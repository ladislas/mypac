# Changelog

All notable changes to this repository will be documented in this file.

This changelog uses an `Unreleased` section for in-flight work and grouped headings inspired by [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the release note format used in [pi-mono](https://github.com/badlogic/pi-mono/blob/084aa2b54d1131c63774133a6a4197be35ba94c3/packages/coding-agent/CHANGELOG.md).

Versioned sections should match the Git tags and GitHub releases published for this repository.

## [Unreleased]

### Added

- Add disposable macOS probes for Headroom connection ownership, cancelled Codex retries and streaming compression recovery. Managed Codex remains on guarded direct SSE. ([#613](https://github.com/ladislas/mypac/issues/613))
- Opt in with `MYPAC_MANAGED_CODEX=1` for `/codex` named login, defaults and session selection, verified footer quota and guarded direct SSE in Pi. Managed Codex bypasses Headroom and disables cache warming. ([#612](https://github.com/ladislas/mypac/issues/612))

- Add idle-only Codex account switching. Saved conversations have one writer, retain account history across forks, and pause for confirmation on override resume or repository default changes. Missing saved transcripts block dispatch. ([#611](https://github.com/ladislas/mypac/issues/611))

- Add private native Pi stores for named Codex accounts and atomic, identity-pinned defaults shared across linked worktrees. Existing logins are not imported. ([#610](https://github.com/ladislas/mypac/issues/610))

- Add an opt-in Codex guard that reserves Pi work before prompt preparation and checks the destination and final identity headers on each direct SSE attempt. ([#609](https://github.com/ladislas/mypac/issues/609))

- Add a macOS LaunchAgent controller and disposable probe for verifying shared Headroom endpoints. ([#606](https://github.com/ladislas/mypac/issues/606))

- Document how to enable Pi's native Code Mode as a personal default while retaining direct tool calls and a per-invocation opt-out. Mypac does not change package consumers' settings. ([#585](https://github.com/ladislas/mypac/issues/585))

- Open PRs, scratch worktrees, and existing Pi sessions from `/pac-worktree`; use `/pac-lwot-worktree` to submit the existing implementation workflow once in a fresh iTerm session. ([#583](https://github.com/ladislas/mypac/issues/583))

### Changed

- Put the project and Pi activity first in interactive window titles, followed by the short branch and compact session name. Hide free-form workflow instructions, follow theme changes and keep final errors across `/reload`. ([#714](https://github.com/ladislas/mypac/issues/714))
- Show a color-coded project name, short branch and linked-worktree marker (`WT`) in the Pi footer instead of the full path. Narrow windows keep the checkout visible above the session details. ([#713](https://github.com/ladislas/mypac/issues/713))
- Hide the Markdown file list in lint output while keeping the file count, summary and diagnostics. ([#706](https://github.com/ladislas/mypac/issues/706))
- Simplify `pac-explore` in Pi and ChatGPT so exploration can end with clarity alone. Standalone exploration stays read-only; parent workflows retain their limited planning permissions. ([#672](https://github.com/ladislas/mypac/issues/672))
- Consolidate `pac-commit` into one workflow and load the gitmoji shortlist only when the emoji choice is unclear. ([#671](https://github.com/ladislas/mypac/issues/671))
- Upgrade `agent-browser` to 0.45.1 and `pi-agent-browser-native` to 0.9.101 together. Sync sets `ephemeral` mode, but neither it nor `fresh` guarantees sign-out. The extension no longer enforces cross-checkout restrictions on managed sessions and saved state. See [#686](https://github.com/ladislas/mypac/issues/686). Restart Pi after upgrading. ([#684](https://github.com/ladislas/mypac/issues/684))
- Refresh the exact mise pins, including Node 26 and hk 2, and remove the markdownlint trust exception. Run `./scripts/install.sh` to update the checkout, global tools and hooks. ([#679](https://github.com/ladislas/mypac/issues/679))

- Run a fixed offline-capable check before Worktrunk merges. See [when to run the full suite locally](docs/development.md#git-and-worktrunk-merge-checks). ([#656](https://github.com/ladislas/mypac/issues/656))

- Keep the iTerm2 window open at an interactive zsh prompt in the selected worktree when Pi exits after `/pac-worktree` or `/pac-lwot-worktree`. ([#628](https://github.com/ladislas/mypac/issues/628))

- Mark clipped footer text with a single dimmed `…` instead of three bright dots. ([#623](https://github.com/ladislas/mypac/issues/623))

- Refuse evaluations of repositories bound to a named Codex account before cloning or copying auth. Isolated children do not inherit managed accounts or defaults. ([#612](https://github.com/ladislas/mypac/issues/612))

- Choose existing checks, one-off probes or permanent regression tests in `pac-tdd` and `pac-diagnose` based on lasting risk. Keep red-green-refactor for new coverage.

- Use short numeric branch names for new mypac issues and repository-isolated Worktrunk paths for any new checkout of a short-format issue branch. Preserve existing worktree paths, branch names and local commits. ([#583](https://github.com/ladislas/mypac/issues/583))

- Show live `/pac-worktree` launch progress and keep a separate result for each launch in the Pi transcript without adding model context. ([#583](https://github.com/ladislas/mypac/issues/583))

- Restore `/pac-llat` as a planning workflow that starts requested investigations, returns evidence-backed findings, and can publish explicitly authorized planning notes without starting implementation. ([#579](https://github.com/ladislas/mypac/issues/579))

- Use GPT-6 Luna for Answer extraction and one Luna `off` profile each for MVP smoke and CCR recovery. Keep mixed suites on Luna `medium`, reserve Sol for demonstrated reasoning gaps, and audit active models on Pi upgrades. ([#577](https://github.com/ladislas/mypac/issues/577))

- Upgrade the five exact Pi development and peer pins to 1.12.0, resolving the semver and minimatch advisories while retaining TypeBox 1.3.27. ([#572](https://github.com/ladislas/mypac/issues/572))

- Upgrade the five exact Pi development and peer pins from 1.6.0 to 1.10.0, retaining TypeBox 1.3.27. Verify delayed MCP calls through direct tools and codemode in normal, Ask and evaluation sessions. ([#569](https://github.com/ladislas/mypac/issues/569))

- Upgrade the five exact Pi development and peer pins from 1.5.0 to 1.6.0; retain TypeBox 1.3.27 and align BTW and `/context` with readonly TUI render output. ([#565](https://github.com/ladislas/mypac/issues/565))

- Upgrade Headroom to 0.47.0. Ordinary Pi Codex sends an opaque workspace ID to the proxy so eligible tool results compress and stream back on retrieval. Keep SSE, the `bash` exclusion and managed Codex bypass. ([#687](https://github.com/ladislas/mypac/issues/687))

- Upgrade the five exact Pi development and peer pins from 1.2.0 to 1.5.0 while retaining TypeBox 1.3.27 and existing extension behavior; verify the new schema-validation boundary, Ask safety, and evaluation isolation. ([#552](https://github.com/ladislas/mypac/issues/552))

- Replace `/worktree` with `/pac-worktree`, with an interactive menu, direct issue input, contextual completions without fixed issue suggestions, stable issue-number reuse restricted to repository-convention branches, cross-repository rejection, branch-type overrides, and explicit Worktrunk hook approval checks instead of `--yes`. Open a parallel Pi process in a new iTerm window with an unsent, editable issue draft, or provide a shell-safe one-line recovery command. ([#550](https://github.com/ladislas/mypac/issues/550))

- Rename `pac-writing-for-pi` to `pac-write-pi-prompts` for Pi slash-command authoring; external consumers referencing the old skill name or path must update. Existing slash commands are unchanged, with no compatibility alias. ([#547](https://github.com/ladislas/mypac/issues/547))
- Remove remaining prose-only review and authoring-skill assertions while preserving Git fixtures and Pi resource contracts; clarify when instruction edits warrant structural tests or agent evaluation. ([#541](https://github.com/ladislas/mypac/issues/541))
- Gather `pac-to-issues` context progressively, preserving governing PRDs and decisions while limiting code exploration to unresolved slicing questions. ([#539](https://github.com/ladislas/mypac/issues/539))
- Rename `pac-pi-skill` to `pac-writing-for-agents` for agent-facing instruction authoring, and `pac-pi-prompt` to `pac-writing-for-pi` for Pi slash-command mechanics. Preserve mypac skill contracts and policy ownership while adding targeted upstream writing guidance. ([#531](https://github.com/ladislas/mypac/issues/531))

### Fixed

- Reject incoming `fixup!` commits before Git and Worktrunk merge into `main`, and run the same checks once per clean attempt. Refresh Git hooks with `mise run hooks`. ([#709](https://github.com/ladislas/mypac/issues/709))
- Fix uv crashes when Pi inspects Bash commands with standalone assignments like `code=$?` or empty double quotes like `python -c ""`. ([#703](https://github.com/ladislas/mypac/issues/703))
- Correct `pac-write-pi-prompts` guidance for no-argument commands and multiline input. Trailing `$@` keeps template text stable without guaranteeing cache reuse or savings. ([#670](https://github.com/ladislas/mypac/issues/670))
- Allow requested fixups on eligible published PR commits and authorized ordinary pushes without granting permission to rewrite history. ([#667](https://github.com/ladislas/mypac/issues/667))
- Match full label names case-insensitively across all pages for issue creation, breakdowns and upstream checkpoints. Failed lookups skip optional labels without triggering setup or repeat publication. ([#666](https://github.com/ladislas/mypac/issues/666))
- List all `pac:needs_info` candidates as unverified in `pac-triage`. Check reporter answers only when resuming the selected issue. ([#665](https://github.com/ladislas/mypac/issues/665))
- Clarify that Pi saves a new slidedeck once and refines only a validated copy, leaving the original intact. ([#664](https://github.com/ladislas/mypac/issues/664))
- Keep new `/context` and `/pac-setup-workflows` reports out of session history and model requests. Show them in Pi’s UI or on stderr without mixing them into machine-readable stdout. ([#663](https://github.com/ladislas/mypac/issues/663))
- Make triage briefs optional and let `/pac-lwot` recover approved scope and exclusions from an issue URL. ([#662](https://github.com/ladislas/mypac/issues/662))
- Use Pi’s current skill index for visible prompt routes. Run session review, review follow-ups and checkpoint helpers from the installed or linked package, not same-named project files. Keep the upstream registry in the project. ([#661](https://github.com/ladislas/mypac/issues/661))
- Resolve the current mise-managed Headroom executable after `/headroom stop --shared` and `/headroom wrap`. Custom and legacy paths stay pinned unless you opt back in with `--bin headroom`. ([#689](https://github.com/ladislas/mypac/issues/689))

- Patch transitive `ws` to 8.23.4 and disable the unnecessary `protobufjs` postinstall script in the checkout. ([#681](https://github.com/ladislas/mypac/issues/681))

- Keep `/session-breakdown` reports out of new session history and model requests. Show project and session IDs instead of titles, filter legacy reports on replay, and cancel summaries that would include them. ([#660](https://github.com/ladislas/mypac/issues/660))
- Update Matt Pocock checkpoint paths and pin removed sources as historical provenance without advancing review baselines. ([#558](https://github.com/ladislas/mypac/issues/558))
- Use `./scripts/install.sh` after pulls to reconcile checkout dependencies as well as global tools. Sync now identifies failed global installs and missing Pi packages or checkout registrations, and rejects unsuccessful version checks even when the version matches. ([#549](https://github.com/ladislas/mypac/issues/549))
- Correct the [catalog](docs/catalog.md#notification-previews) to list opt-in `/codex` and explain how to disable terminal notifications that can preview up to 200 characters of assistant text. ([#638](https://github.com/ladislas/mypac/issues/638))
- Verify exact tool versions, Pi package pins, and checkout paths during sync so prereleases and longer names no longer pass as matches. ([#636](https://github.com/ladislas/mypac/issues/636))
- Preserve peer prompt sections across persona changes and reloads, prefer the validated workflow owner, and count only present shared guidance in `/context`. ([#645](https://github.com/ladislas/mypac/issues/645))
- Preserve Pi’s configured shell and command prefix when uv adds Python shims to native Bash calls. ([#635](https://github.com/ladislas/mypac/issues/635))
- Use `MYPAC_PACKAGE_ROOT` from shared guidance for hidden workflows and `/pac-llat`. Ask when package ownership is unclear instead of reading same-named project files. ([#634](https://github.com/ladislas/mypac/issues/634))
- Stop managed `/pac-lwot-worktree` launches before auto-send unless the new session has an active Codex guard using the original policy store. ([#633](https://github.com/ladislas/mypac/issues/633))
- Reject missing evaluation resources and mismatched workflow templates before launch. A successful child exit without an assistant turn no longer passes. ([#632](https://github.com/ladislas/mypac/issues/632))
- Resolve evaluation profiles the same way Pi does so a literal `~` in `PI_CODING_AGENT_DIR` cannot bypass a repository’s named Codex account restriction. ([#631](https://github.com/ladislas/mypac/issues/631))
- Ignore repository-local Git environment overrides during evaluations so disposable checkouts and evidence capture cannot reset the caller’s staged changes. ([#630](https://github.com/ladislas/mypac/issues/630))
- Prevent duplicate `/pac-lwot-worktree` submissions across Pi processes. Automatic launch and manual recovery share one single-use ID that expires after five minutes. ([#624](https://github.com/ladislas/mypac/issues/624))

- Offer `/codex fork` in the blocked TUI when another writer owns the conversation. The copy gets its own writer and verifies inherited account consent independently. ([#612](https://github.com/ladislas/mypac/issues/612))

- Refuse managed Codex account changes if Pi work arrives during confirmation or authentication, including messages queued for the next turn. ([#612](https://github.com/ladislas/mypac/issues/612))

- Keep Headroom running across Pi exits with a shared macOS LaunchAgent. `/headroom stop` affects only this window; use `stop --shared` to disable the service or `wrap --external --port <port>` for an independent proxy. ([#608](https://github.com/ladislas/mypac/issues/608))

- Preserve provider ownership during Headroom routing changes. Keep status, notifications and footer in sync when switching models, bypassing compression for managed Codex or waiting for model reselection. ([#607](https://github.com/ladislas/mypac/issues/607))

- Make `pac-eval` exit nonzero after saving evidence and printing the summary if any run did not pass. ([#596](https://github.com/ladislas/mypac/issues/596))
- List changed files from the same base-to-final diff as the retained patch, including committed and untracked paths. ([#596](https://github.com/ladislas/mypac/issues/596))
- Keep evaluation evidence links relative to the generated HTML when regenerating reports elsewhere. ([#596](https://github.com/ladislas/mypac/issues/596))
- Preserve UTF-8 characters split across chunks in evaluation stdout and stderr. ([#596](https://github.com/ladislas/mypac/issues/596))
- Give each `pac-eval` invocation a fresh default directory and reject existing explicit destinations so reruns and concurrent starts cannot overwrite evidence or combine session costs. ([#595](https://github.com/ladislas/mypac/issues/595))

- Keep `pac-eval` child homes and Pi credentials in private temporary storage outside retained evidence, and clean up even when setup or result writing fails. ([#594](https://github.com/ladislas/mypac/issues/594))

- Prevent label-health checks from editing or deleting comments by people or other bots that quote the warning marker. ([#593](https://github.com/ladislas/mypac/issues/593))
- Check settings fixups by executing the loader. Separate report fields and recovered facts from manual session review in progressive review, triage and CCR evaluations. ([#591](https://github.com/ladislas/mypac/issues/591))
- Evaluate working-tree-only review fixes against a disposable partially staged Git fixture, including unrelated user edits. ([#591](https://github.com/ladislas/mypac/issues/591))
- Keep hook reconciliation tests from downloading `hk`: reuse the installed mise pin, with time limits and install guidance when it is missing.
- Clear stale provider quotas on model changes and ignore out-of-order refreshes or responses from a closed footer, without changing the custom footer layout. ([#575](https://github.com/ladislas/mypac/issues/575))
- Keep literal leading `@` in `/context` skill-read tracking so reading a different file no longer marks the similarly named skill as loaded. ([#572](https://github.com/ladislas/mypac/issues/572))
- Count persisted Pi cache-warming usage once in the footer and session breakdown, attributing it to the model that incurred it without treating it as conversation context. ([#566](https://github.com/ladislas/mypac/issues/566))
- Keep bash results readable through Headroom by using SSE for routed Codex requests and excluding `bash` from lossy compression on managed proxies. ([#560](https://github.com/ladislas/mypac/issues/560))
- Fix `/pac-worktree` iTerm launches when Pi is only on the interactive shell's PATH.
- Report native blocked status while Answer and Review inline dialogs await a user decision, without marking extraction or summary loaders as blocked. ([#555](https://github.com/ladislas/mypac/issues/555))
- Prioritize API-equivalent token value in session-breakdown and evaluation reports, preserving Pi's existing Codex estimates and reusing its pricing for subscription billed-zero/missing costs. Retain targeted Copilot estimates, distinguish cost provenance, and keep historical evaluation results readable without treating unknown costs as provider-billed or rewriting stored data. ([#554](https://github.com/ladislas/mypac/issues/554))
- Reserve persistent `pac-caveman` mode for explicit caveman intent, not ordinary brevity requests, and recognize natural-language exits. ([#545](https://github.com/ladislas/mypac/issues/545))
- Require a remote-source inspection need before invoking `pac-librarian`; incidental repository references no longer justify cloning or refreshing. ([#543](https://github.com/ladislas/mypac/issues/543))
- Write complete handoff documents before reading them back, and report read-back failures without claiming successful verification. ([#536](https://github.com/ladislas/mypac/issues/536))
- Keep PR and branch reviews read-only and limited to committed changes; preserve partial staging and unrelated user edits when fixing uncommitted findings. ([#535](https://github.com/ladislas/mypac/issues/535))
- Preserve full theme provenance notes in the upstream registry by quoting values containing issue references.

### Removed

- Remove `compact-verification-output`. Pi now shows its native `npm run check:pi-compatibility` output instead of replacing some successful runs with a pass count. ([#637](https://github.com/ladislas/mypac/issues/637))

- Drop the unused direct `diff` dependency. Pi still brings it in transitively. ([#599](https://github.com/ladislas/mypac/issues/599))

- Remove the unsupported `pac-eval` and `pac-setup-workflows` npm binaries. Both tools still run [from a checkout](docs/development.md#tooling). ([#597](https://github.com/ladislas/mypac/issues/597))

- Retire the Answer, Ask, Review, and GHI extensions, including their commands and Answer shortcut. Review and GitHub issue creation still work through skills. Ask's read-only guard is gone, and a default resume can restore broader tools. Follow the [safe resume instructions](docs/development.md#resuming-sessions-from-before-ask-and-review-were-removed) before continuing a historical Ask session. ([#587](https://github.com/ladislas/mypac/issues/587))

- Remove the BTW extension and its `/btw` command. Existing sessions and sidechat histories remain untouched. ([#569](https://github.com/ladislas/mypac/issues/569))

## [2.0.0] - 2026-10-15

### Breaking Changes

- Remove `/files`, its Ctrl+Shift+O, Ctrl+Alt+F, and Ctrl+Shift+R shortcuts, `/todos`, the `todo` tool, and their workflow integrations. Existing `.pi/todos` data, settings, lock files, and custom `PI_TODO_PATH` contents are preserved; no migration or cleanup runs. ([#515](https://github.com/ladislas/mypac/issues/515))

### Changed

- Keep `/pac-fix-copilot-review` focused on Copilot findings, delegate repair and fixup procedures, and require verified publication on the PR before resolving threads. ([#474](https://github.com/ladislas/mypac/issues/474))
- Review complete `/pac-to-prd` drafts at one approval checkpoint, preserving draft-only requests, existing publication authorization, and approved draft content. ([#476](https://github.com/ladislas/mypac/issues/476))
- Require rebasing mypac PR branches onto the repository's current default branch resolved from authoritative metadata, using its remote-tracking ref consistently for local verification and a user-only, explicit-lease force-push handoff instead of merging the default branch into PR branches. ([#512](https://github.com/ladislas/mypac/issues/512))
- Document BTW's main-session model inheritance, synchronization before subsequent prompts, and separate thinking-level behavior. ([#124](https://github.com/ladislas/mypac/issues/124))
- Upgrade the exact Pi host-package contract from 0.84.3 to 1.2.0, align Pi codemode at 1.2.0, and upgrade TypeBox from 1.3.7 to 1.3.27; remove the retired experimental `pi-server` dependency and validate bundled themes against Pi's published schema.
- Remove misleading workflow simulations and prose-only test checks; preserve behavioral, resource, and template contracts while simplifying configuration assertions. ([#505](https://github.com/ladislas/mypac/issues/505))
- Keep evaluation tooling isolated from configured MCP servers and document the external Azure provider-ID migration. ([#503](https://github.com/ladislas/mypac/issues/503))
- Migrate active evaluation Luna profiles to GPT-6 Luna, preserving isolated evaluation startup. ([#499](https://github.com/ladislas/mypac/issues/499))
- Deliver actionable GitHub-backed `/pac-lwot` work through a verified PR by default, with on-demand publication guidance, existing-PR reuse, and a concise canonical delivery report. ([#501](https://github.com/ladislas/mypac/issues/501))
- Use closing issue links for completed implementation when only post-push hosted checks remain; keep non-closing links for genuinely unfinished work. ([#497](https://github.com/ladislas/mypac/issues/497))
- Upgrade workflow actions to checkout v7, setup-node v7, and mise-action v5, retaining mise's default 24h minimum release age. ([#495](https://github.com/ladislas/mypac/issues/495))
- Upgrade managed Headroom from 0.36.5 to 0.41.0 with all extras. ([#461](https://github.com/ladislas/mypac/issues/461), [#491](https://github.com/ladislas/mypac/issues/491), [#510](https://github.com/ladislas/mypac/issues/510))

### Fixed

- Name repository-first multiline `/pac-lwot` and `/pac-llat` sessions after the task, preserving repository fallbacks and issue/PR names. ([#526](https://github.com/ladislas/mypac/issues/526))
- Upgrade `fflate` to `^0.8.3` to resolve GHSA-px8p-9vwx-vf98 (CVE-2026-45820). ([#524](https://github.com/ladislas/mypac/issues/524))
- Keep slidedeck refinement authorization for consecutive edits to the copied revision until the run ends, preserving copy-first target restrictions and explicit interrupted-flow resumption. ([#470](https://github.com/ladislas/mypac/issues/470))
- Restore `/context` loaded-skill markers from the active branch after tree navigation and session replacement, invalidate the captured prompt, and keep repeated reads cached. ([#473](https://github.com/ladislas/mypac/issues/473))
- Use mvdan/sh's Bash parser for uv interception instead of scanning shell data or rejecting editor-parser recovery errors, preserving Python/pip guidance for executable invocations while allowing quoted examples and multiple heredocs on one command; stop Python shims from rejecting script arguments as module invocations. Document supported syntax and interception limits. ([#472](https://github.com/ladislas/mypac/issues/472))
- Align AFK issue classification and triage guidance with independent implementation readiness while preserving existing publication authorization and repository restrictions. ([#475](https://github.com/ladislas/mypac/issues/475))
- Keep shallow cached checkouts current across multi-commit upstream advances and fail path-only lookups honestly when local work leaves a checkout stale. ([#469](https://github.com/ladislas/mypac/issues/469))
- Select Python 3.13 for managed Headroom, avoiding missing ONNX Runtime wheels when macOS bootstrap encounters Python 3.15. ([#510](https://github.com/ladislas/mypac/issues/510))
- Require an exact Pi codemode peer aligned with the supported Pi host version so fresh consumers avoid incompatible declarations APIs.
- Keep Ask mode read-only when direct MCP tools register late or session replay restores tool declarations; block non-read tool calls during Ask mode. ([#503](https://github.com/ladislas/mypac/issues/503))
- Refresh installed hk hooks during setup and sync reconciliation so newly configured `commit-msg` checks reject literal `\\n` before commit creation. ([#492](https://github.com/ladislas/mypac/issues/492))
- Recover from raw Headroom CCR placeholders via a bounded or persisted alternative read instead of treating previously fetched source as missing; the upstream Codex CCR fix remains unverified. ([#491](https://github.com/ladislas/mypac/issues/491))
- Allow standard changelog subsections to repeat across releases while rejecting duplicate siblings, and require mypac work to consider notable release-note entries. ([#489](https://github.com/ladislas/mypac/issues/489))
- Terminate evaluation process groups after a 250 ms timeout grace period so persistent descendants cannot delay completion. ([#468](https://github.com/ladislas/mypac/issues/468))
- Retain committed, staged, unstaged, and untracked implementation evidence from Pi evaluation runs, with explicit capture failures. ([#467](https://github.com/ladislas/mypac/issues/467))

### Added

- Add opt-in macOS desktop computer use through the managed upstream `pi-computer-use` 0.5.1 package, disabled in normal Pi sessions. ([#464](https://github.com/ladislas/mypac/issues/464))
- Add scannable Human summaries to `pac-to-issues` and `pac-to-prd` published issues while preserving their detailed specifications and readiness labels. ([#487](https://github.com/ladislas/mypac/issues/487))

## [1.0.0] - 2026-09-03

### Added

- Added a canonical runtime-neutral `pac-slidedeck` presentation-design skill, consumed by the Pi slidedeck extension and exported as the fifth ChatGPT Agent Skill. ([#452](https://github.com/ladislas/mypac/issues/452))
- Added a first-class mise task that installs checkout dependencies and builds and validates upload-ready ChatGPT Agent Skills packages. ([#451](https://github.com/ladislas/mypac/issues/451))
- Added deterministic ChatGPT Agent Skills exports for `pac-deep-read`, `pac-grill-me`, `pac-zoom-out`, and `pac-explore`, with fail-closed portability validation and uploadable per-skill archives. ([#447](https://github.com/ladislas/mypac/issues/447))
- Added explicit-only `/pac-session-review` with metadata-first discovery, bounded selected-session events, current-artifact verification, and #411 ownership routing while keeping `/session-breakdown` aggregate-only. ([#82](https://github.com/ladislas/mypac/issues/82))
- Added targeted Pi bash-result compaction for successful `npm run check:pi-compatibility` runs, preserving failures, warnings, and retrievable full output. ([#395](https://github.com/ladislas/mypac/issues/395))
- Added a deterministic repository-edit evaluation scenario, fixed two-profile smoke matrix, strict external verifier, and complete maintainer workflow documentation. ([#380](https://github.com/ladislas/mypac/issues/380))
- Added schema-versioned canonical evaluation results and deterministic self-contained HTML comparison reports with offline regeneration, partial-evidence warnings, and lightweight human-review placeholders. ([#379](https://github.com/ladislas/mypac/issues/379))
- Added a manifest-driven local Pi evaluation runner with dry-run matrix previews, disposable repository clones, fresh pinned-configuration sessions, external verification, and retained normalized evidence. ([#377](https://github.com/ladislas/mypac/issues/377))
- Added Codex subscription-backed web search with source citations through the pinned `pi-codex-search` Pi package. ([#319](https://github.com/ladislas/mypac/issues/319))
- Added pinned bootstrap and sync workflows for mypac's global CLI tools, Pi packages, browser payload, and default screenshot directory. ([#352](https://github.com/ladislas/mypac/issues/352))
- Added a single clean-install Pi compatibility gate covering effective dependency versions, typechecking, and the complete behavior suite. ([#330](https://github.com/ladislas/mypac/issues/330))
- Added a clean package-consumer fixture covering peer installation, resource discovery and reload, project trust, malformed-resource isolation, prompt composition, dynamic tools, and recoverable guards. ([#329](https://github.com/ladislas/mypac/issues/329))
- Added hermetic routing coverage proving Answer and BTW preserve Pi API-key, OAuth, Headroom, scoped-model, custom-provider, cancellation, and teardown behavior. ([#327](https://github.com/ladislas/mypac/issues/327))
- Added a `/headroom` Pi extension for routing supported providers through a managed or externally detected Headroom proxy.
- Added cost-focused `/session-breakdown` stats with a compact colorized default report, trend insights, model/directory cost bars, an outlier diagnostic summary, top-5 session/model/directory drill-downs, worktree-aware directory grouping, and cache/context metrics when available. ([#280](https://github.com/ladislas/mypac/issues/280))
- Added a `/persona` Pi extension and `personas/` prompt-content directory for enabling reusable runtime personas, starting with the preserved Rick persona. ([#37](https://github.com/ladislas/mypac/issues/37))
- Added a repo-local Worktrunk extension with `/worktree issue <issue-number-or-url>`, issue-derived branch names, create-or-reuse behavior, Worktrunk `pre-start` setup hooks, and workflow documentation for parallel Pi issue work. ([#85](https://github.com/ladislas/mypac/issues/85))
- Added non-issue Worktrunk shortcuts for explicit branch worktrees, listing worktrees, and showing current worktree status from Pi. ([#270](https://github.com/ladislas/mypac/issues/270))
- Added a custom Pi footer extension with write-cache token totals, provider-qualified model labels, context/budget threshold coloring, Codex/Copilot/Claude usage bars, and no default auto-compaction percentage segment. ([#265](https://github.com/ladislas/mypac/issues/265))
- Added hooks that block `fixup!` commits from being merged or pushed into `main` through the local workflow. ([#259](https://github.com/ladislas/mypac/issues/259))
- Added optional Standards + Spec follow-up review support with a dedicated `pac-review-standards-spec` skill and `/review-end` summaries that preserve default, standards, and spec findings separately. ([#255](https://github.com/ladislas/mypac/issues/255))
- Added `/pac-fix-copilot-review` for addressing GitHub Copilot PR review comments with explicit fixup commits and resolved review threads. ([#246](https://github.com/ladislas/mypac/issues/246))
- Added a `notify` Pi extension that sends terminal notifications with the latest assistant response summary when Pi is ready for input, using terminal-specific OSC sequences with OSC 777 as the fallback. ([#236](https://github.com/ladislas/mypac/issues/236))
- Added `.pac/upstream-sources.yaml`, `pac-upstream-checkpoints`, and `/pac-upstream-checkpoints` for reviewing borrowed upstream sources, tracking local artifacts, and creating checkpoint issues. ([#192](https://github.com/ladislas/mypac/issues/192))
- Added `pac-tdd` as a standalone pragmatic TDD skill with lightweight notes for tests, mocking, refactoring, deep modules, and interface design. ([#155](https://github.com/ladislas/mypac/issues/155))
- Added this changelog to track notable repository changes and future GitHub releases. ([#139](https://github.com/ladislas/mypac/issues/139))
- Added a `/pac-slidedeck` extension command and `save_slidedeck` tool that generate presentation-style HTML decks under `~/.pi/agent/slidedecks/` instead of the repo workspace. ([#131](https://github.com/ladislas/mypac/issues/131))
- Added `pac-grill-with-docs`, its thin `/pac-grill-with-docs` prompt, and an initial repo-root `CONTEXT.md` to support GitHub-first grilling, issue-backed ADR comments, and sparing local context updates. ([#157](https://github.com/ladislas/mypac/issues/157))
- Added the GitHub-native PRD-to-issues workflow pieces, including `pac-to-prd`, `pac-to-issues`, and their slash-command docs. ([#142](https://github.com/ladislas/mypac/issues/142))
- Added `pac-improve-architecture`, its thin `/pac-improve-architecture` prompt, and adapted deepening guidance files for issue-aware architecture review without GitHub write-back or automatic `CONTEXT.md` edits. ([#177](https://github.com/ladislas/mypac/issues/177))
- Added `pac-diagnose`, its thin `/pac-diagnose` prompt, and a HITL reproduction-loop template for disciplined bug and performance-regression diagnosis. ([#194](https://github.com/ladislas/mypac/issues/194))
- Added `/pac-zoom-out` as a lightweight prompt for mapping a code area without creating a full skill. ([#195](https://github.com/ladislas/mypac/issues/195))
- Added `pac-triage`, its thin `/pac-triage` prompt, durable agent-brief guidance, GitHub-first wontfix handling, and `out of scope` scope-boundary comments. ([#196](https://github.com/ladislas/mypac/issues/196))
- Added `/pac-setup-workflows` to check and explicitly apply canonical `pac:*` GitHub workflow labels, including legacy label migration planning. ([#199](https://github.com/ladislas/mypac/issues/199))
- Added a `pac-setup-workflows` shell CLI that reuses the canonical label setup core for terminal checks and explicitly confirmed applies. ([#205](https://github.com/ladislas/mypac/issues/205))
- Added a pac label-health GitHub Actions workflow that maintains one managed warning comment for conflicting or drifted issue workflow labels. ([#203](https://github.com/ladislas/mypac/issues/203))

### Removed

- Retired completed Phase 1/2 model-comparison campaign fixtures after confirming the generic `pac-eval` harness already owns their reusable execution, configuration, matrix, and reporting invariants. ([#391](https://github.com/ladislas/mypac/issues/391))

- Removed the unused `/commit` extension; `pac-commit` remains the canonical commit workflow. ([#347](https://github.com/ladislas/mypac/issues/347))
- Removed OpenSpec prompts, skills, docs, and artifacts in favor of the GitHub-native planning workflow, and kept `/pac-explore` as a non-OpenSpec discovery mode. ([#216](https://github.com/ladislas/mypac/issues/216))

### Fixed

- Completed the phased runtime-environment closure by preflighting Pi before application sync, enforcing bundled npm installation ownership behaviorally, and correcting phase-safe sync and Headroom documentation. ([#430](https://github.com/ladislas/mypac/issues/430))
- Stabilized pac-eval timeout telemetry coverage by synchronizing timeout delivery after the fake child writes its partial session. ([#440](https://github.com/ladislas/mypac/issues/440))
- Prevented resumed `/pac-lwot` workflows from drifting beyond their authoritative target by re-grounding before implementation and checking target-to-slice closure before commit preparation. ([#438](https://github.com/ladislas/mypac/issues/438))
- Made `pac-commit` put `Closes #N` in completing issue-backed commit bodies and `Refs #N` in partial or supporting commits, independently of PR-body generation. ([#426](https://github.com/ladislas/mypac/issues/426))
- Prevented commits containing literal `\\n` text with a repository-local hk `commit-msg` check while preserving genuine multiline messages. ([#425](https://github.com/ladislas/mypac/issues/425))
- Made clean-room bootstrap install pinned `uv` before pipx-backed checkout tools. ([#423](https://github.com/ladislas/mypac/issues/423))
- Made `pac-review` keep its default defect and safety rubric concise while loading fix-session guidance conditionally and gathering explicit Standards + Spec context by changed-path applicability. ([#371](https://github.com/ladislas/mypac/issues/371))

- Made `pac-triage` gather issue context progressively by requested action while preserving deep bug-readiness, needs-info, durable-decision, and scope-precedent branches. ([#368](https://github.com/ladislas/mypac/issues/368))
- Made `/pac-lwot` reuse complete structured GitHub issue reads across target resolution and execution gating instead of re-fetching body or state metadata. ([#405](https://github.com/ladislas/mypac/issues/405))
- Made `/pac-upstream-checkpoints` resolve named registry scopes by stable ID before loading full registry, model, watch, or publication context. ([#373](https://github.com/ladislas/mypac/issues/373))
- Strengthened `/pac-llat` so complete structured GitHub reads classify directly and duplicate body/metadata fetches are explicitly forbidden. ([#397](https://github.com/ladislas/mypac/issues/397))
- Improved minimal and low thinking-level contrast across all bundled themes. ([#331](https://github.com/ladislas/mypac/issues/331))
- Made the current fullscreen transcript-search match visually distinct across all bundled themes. ([#331](https://github.com/ladislas/mypac/issues/331))
- Corrected Footer and Session Breakdown accounting for Pi 0.84.2 tool, summary, cache, response-model, adjustment, and v4 usage-ledger metadata without duplicate totals. ([#328](https://github.com/ladislas/mypac/issues/328))
- Restored Pi 0.84.2 fullscreen compatibility for transcript search, file reveal, maximum-thinking footer colors, and bundled themes. ([#325](https://github.com/ladislas/mypac/issues/325))
- Made project review guidelines respect Pi trust decisions and Pi-owned configuration paths honor default and overridden agent roots without moving mypac todo data. ([#323](https://github.com/ladislas/mypac/issues/323))
- Made extension UI mode-safe across TUI, RPC, JSON, and print execution while preserving RPC dialogs and notifications. ([#322](https://github.com/ladislas/mypac/issues/322))
- Fixed Headroom footer savings to show current Pi-session deltas instead of proxy-global totals. ([#309](https://github.com/ladislas/mypac/issues/309))
- Extended Headroom proxy startup waiting and surfaced elapsed startup progress in the `/headroom wrap` status indicator.

### Changed

- Added pinned mise-managed GitHub CLI and prebuilt Worktrunk applications with executable-ownership checks, a non-destructive Worktrunk smoke test, and fresh-shell setup documentation. ([#432](https://github.com/ladislas/mypac/issues/432))
- Phased bootstrap around mise-managed Node 24 LTS (including bundled npm) and uv foundation tools, with pre-mutation mise integration checks and explicit Pi runtime compatibility verification. ([#431](https://github.com/ladislas/mypac/issues/431))
- Split `pac-commit` fixup and history-rewrite guidance into an on-demand reference while retaining normal atomic-commit safety in the core skill. ([#370](https://github.com/ladislas/mypac/issues/370))
- Made `pac-pi-extension` verify pinned Pi APIs through targeted installed documentation sections and examples before broad fallback reads. ([#365](https://github.com/ladislas/mypac/issues/365))
- Audited all 24 skill invocation modes, locked the model-visible and workflow-only sets in regression coverage, and narrowed `pac-improve-architecture` to explicit architecture requests. ([#367](https://github.com/ladislas/mypac/issues/367))
- Gated `/pac-lwot` execution before repository preparation so completed targets stop without loading implementation or commit context. ([#361](https://github.com/ladislas/mypac/issues/361))
- Preferred structured GitHub and repository tooling over browser automation when direct APIs or local data provide the required information. ([#362](https://github.com/ladislas/mypac/issues/362))
- Made `/pac-llat` a progressive-context router and kept workflow-only planning skills out of automatic model context. ([#359](https://github.com/ladislas/mypac/issues/359))
- Avoided redundant structured GitHub issue reads during `/pac-llat` classification while preserving necessary follow-up verification. ([#393](https://github.com/ladislas/mypac/issues/393))
- Upgraded the pinned Headroom installation to 0.36.5.
- Made safe Git execution hygiene—branch checks, atomic slice commits, unrelated-change isolation, and explicit authorization for history operations—the default for natural-language implementation. ([#349](https://github.com/ladislas/mypac/issues/349))
- Upgraded development and peer dependency baseline to Pi 0.84.3, adopting session-scoped model defaults for Headroom routing refreshes and BTW side-session model synchronization. ([#345](https://github.com/ladislas/mypac/issues/345))
- Made `/context` use Pi's structured system-prompt inputs for context-file attribution, including overrides, nested projects, worktrees, and reloaded resources. ([#324](https://github.com/ladislas/mypac/issues/324))
- Upgraded the development and peer dependency baseline to Pi 0.84.2, migrating Answer model completion and BTW child runtimes to the canonical model runtime APIs. ([#321](https://github.com/ladislas/mypac/issues/321))
- Streamlined the README around package discovery and first use, moving the complete asset catalog and contributor/integration reference material into dedicated documentation. ([#303](https://github.com/ladislas/mypac/issues/303))
- Promoted `/pac-zoom-out` to a standalone lightweight `pac-zoom-out` skill for mapping unfamiliar code areas. ([#241](https://github.com/ladislas/mypac/issues/241))
- Improved `/worktree issue` feedback with progress notifications, a prominent next-command code block, and a suggested `pi` launch prompt that starts `/pac-lwot` for the issue. ([#272](https://github.com/ladislas/mypac/issues/272))
- Taught implementation-oriented prompts to load `pac-tdd` selectively for behavior-changing work, bug fixes, and regression coverage. ([#210](https://github.com/ladislas/mypac/issues/210))
- Preserved full-history `pac-librarian` checkouts during refreshes so upstream checkpoint range reviews are not re-shallowed after unshallowing. ([#232](https://github.com/ladislas/mypac/issues/232))
- Taught `/ghi` issue creation to infer existing pac workflow state labels and warn users to run `/pac-setup-workflows` when expected labels are missing. ([#202](https://github.com/ladislas/mypac/issues/202))
- Aligned label-dependent workflows on canonical `pac:*` labels and `/pac-setup-workflows` warnings instead of legacy label fallbacks. ([#199](https://github.com/ladislas/mypac/issues/199))
- Added one-off optional custom instruction prompts to `/review-start` selector runs and `/review-end` summarize/fix flows, with Enter-to-skip and Esc-to-cancel behavior while keeping `--extra` and shared review instructions unchanged. ([#115](https://github.com/ladislas/mypac/issues/115))
- Taught `/pac-lwot` to treat linked `## PRDs` and `## Decisions` issue artifacts as first-class planning context, prefer the latest linked PRD iteration, and report which artifacts informed its plan. ([#164](https://github.com/ladislas/mypac/issues/164))
- Renamed `/review` to `/review-start` and `/end-review` to `/review-end` for a consistent review command pair. ([#108](https://github.com/ladislas/mypac/issues/108))
- Added a repo-local skill for updating `CHANGELOG.md` during normal agent-driven work and preparing release sections on request. ([#139](https://github.com/ladislas/mypac/issues/139))
- Refined the `/pac-slidedeck` workflow so saved-deck replies include a clickable Markdown link and the shared scaffold now follows the preferred issue #85 deck styling more closely. ([#131](https://github.com/ladislas/mypac/issues/131))
- Strengthened the repo-local authoring guidance for skills, prompts, and extensions, and aligned the GitHub-native prompt and commit extension follow-up changes to that guidance. ([#144](https://github.com/ladislas/mypac/issues/144))
- Renamed `/btw` sidecar sessions to sidechats and switched BTW persistence to the new `.btw-sidechats` / `btw-sidechat-state` names, which stops reusing older BTW saved state. ([#114](https://github.com/ladislas/mypac/issues/114))
- Improved the `save_slidedeck` tool with an optional per-slide `eyebrow` field, 6 new CSS layout classes (`.stat`, `.badge`, `.section`, `.statement`, `.quote`, `.steps`), a rewritten prompt cheat sheet with one HTML snippet per pattern, and several rendering bug fixes (badge wrapping, steps layout, footer/nav alignment, `.badge.progress` class collision, mobile viewport layout, duplicate headings in cheat-sheet examples). ([#150](https://github.com/ladislas/mypac/issues/150))
- Hardened the `/pac-slidedeck` refinement workflow: separated creation (uses `save_slidedeck` once) from refinement (strict copy-first flow to the next `-vN` file); added runtime guardrails that block `write`, multi-file edits, and shell mutation beyond a validated single-file `cp`; allowed `edit`, `edit.multi`, and single-file `edit.patch` against the pending copied file only; and extended session state to track both current deck and pending refinement target across session reconstruction. ([#173](https://github.com/ladislas/mypac/issues/173))
- Added `pac-grill-me` and `pac-caveman` skills and thin prompts, adapted from mattpocock/skills. `/pac-grill-me [topic]` enters relentless one-question-at-a-time interview mode; `/pac-caveman` enters ultra-compressed communication mode (~75% token reduction). ([#158](https://github.com/ladislas/mypac/issues/158))
