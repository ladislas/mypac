# Asset catalog

mypac groups reusable Pi assets by how they affect a session. Repo-local prompts and skills use the `pac-` prefix to avoid collisions with other packages.

## Extensions

| Extension | Surface | What it adds |
| --- | --- | --- |
| [`codex`](../extensions/codex/) | `/codex` (opt-in: `MYPAC_MANAGED_CODEX=1`) | Manage named Codex accounts, repository and global defaults, and session overrides. See [requirements](integrations.md#managed-codex-accounts-opt-in) and [limits](integrations.md#coverage-and-limits). |
| [`context`](../extensions/context/) | `/context` | Loaded-context and skill visibility |
| [`footer`](../extensions/footer/) | Footer and [window title](#window-title) | Color-coded project, short branch and `WT` for linked worktrees; session, model, context, cache, cost and provider usage |
| [`headroom`](../extensions/headroom/) | `/headroom` | Optional local Headroom proxy lifecycle and status |
| [`notify`](../extensions/notify/) | `/notify-test`, background behavior | Terminal notifications with [assistant text previews](#notification-previews) |
| [`pac-setup-workflows`](../extensions/pac-setup-workflows/) | `/pac-setup-workflows` | GitHub workflow label inspection and setup |
| [`personas`](../extensions/personas/) | `/persona` | Runtime persona discovery and selection |
| [`session-breakdown`](../extensions/session-breakdown/) | `/session-breakdown` | Session cost, model, directory, cache, and context statistics |
| [`session-names`](../extensions/session-names/) | Background behavior | Work-context names for implementation and planning sessions |
| [`shared-append-system`](../extensions/shared-append-system/) | Background behavior | Shared guidance, validated workflow root and terse response steering in native Pi sections |
| [`slidedeck`](../extensions/slidedeck/) | `/pac-slidedeck` | Self-contained HTML presentations saved outside the repository |
| [`undo`](../extensions/undo/) | `/undo` | Restore the previous user message to the editor |
| [`uv`](../extensions/uv/) | `tool_call` (Bash) | Redirect Python workflows toward `uv` |
| [`whimsical`](../extensions/whimsical/) | Background behavior | Rotating working messages while Pi runs |
| [`pac-worktree`](../extensions/pac-worktree/) | `/pac-worktree`, `/pac-lwot-worktree` | Open issue, PR, scratch, and resumed Pi workspaces in iTerm; optionally submit `/pac-lwot` on launch |

### Window title

In regular and fullscreen Pi, `🟠 mypac ⏳ · feature/714 · lwot #714` puts the project and activity first. Linked worktrees share the checkout’s project color. Missing colors, branches and session names are omitted. The circle follows theme changes. Compact names are display-only; `/resume` still shows the saved name.

Pi stores no name origin. The title treats `lwot - …` and `llat - …` as workflow names, showing only the prefix unless the suffix is an issue or PR reference. This also protects older sessions. Other manual names appear as entered.

- 🌱 New conversation, before the first user message.
- ⏳ Working, including automatic retries and queued continuations.
- 💬 Waiting for input, including a blocking dialog, a completed response or an interruption. This does not imply task success.
- ❌ Final technical error after automatic recovery ends. Reloading extensions keeps the error. Starting another run or changing sessions clears it.

### Notification previews

When a turn settles in the TUI, `notify` sends the terminal up to 200 characters of the latest nonempty assistant text. If there’s no preview, it sends “Ready for input”. `/notify-test` sends a fixed test message, not conversation text.

Your terminal and OS notification settings determine whether previews appear in desktop banners or on the lock screen. To keep assistant text out of notifications, run `pi config`, disable `notify` under mypac’s extensions, and restart Pi. Use `pi config --local` for a project-only override.

## Skills

Skills contain reusable instructions. Pi may load model-invocable skills when a task matches; workflow-only skills marked `disable-model-invocation: true` are loaded through explicit workflow entrypoints.

| Skill | Purpose |
| --- | --- |
| [`pac-caveman`](../skills/pac-caveman/SKILL.md) | Ultra-compressed communication mode |
| [`pac-changelog`](../skills/pac-changelog/SKILL.md) | Maintain the repository changelog |
| [`pac-commit`](../skills/pac-commit/SKILL.md) | Plan and create atomic commits |
| [`pac-deep-read`](../skills/pac-deep-read/SKILL.md) | Analyze documents for hidden implications, tensions, takeaways, and blind spots |
| [`pac-diagnose`](../skills/pac-diagnose/SKILL.md) | Diagnose bugs and performance regressions systematically |
| [`pac-explore`](../skills/pac-explore/SKILL.md) | Explore ideas and options without implementing |
| [`pac-github`](../skills/pac-github/SKILL.md) | Interact with GitHub through `gh` |
| [`pac-github-issue-create`](../skills/pac-github-issue-create/SKILL.md) | Create GitHub issues from Pi |
| [`pac-grill-me`](../skills/pac-grill-me/SKILL.md) | Stress-test a plan one question at a time |
| [`pac-grill-with-docs`](../skills/pac-grill-with-docs/SKILL.md) | Refine issue-backed work and preserve decisions |
| [`pac-handoff`](../skills/pac-handoff/SKILL.md) | Prepare concise context for another session or agent |
| [`pac-improve-architecture`](../skills/pac-improve-architecture/SKILL.md) | Find and evaluate architecture improvements |
| [`pac-librarian`](../skills/pac-librarian/SKILL.md) | Cache remote repositories for reference work |
| [`pac-pi-extension`](../skills/pac-pi-extension/SKILL.md) | Create and refactor Pi extensions safely |
| [`pac-writing-for-agents`](../skills/pac-writing-for-agents/SKILL.md) | Author agent-facing instructions, including skills, prompts, policies, personas, and references |
| [`pac-write-pi-prompts`](../skills/pac-write-pi-prompts/SKILL.md) | Author Pi slash-command templates: frontmatter and cache-friendly argument placement |
| [`pac-review`](../skills/pac-review/SKILL.md) | Review code changes using the project rubric |
| [`pac-review-standards-spec`](../skills/pac-review-standards-spec/SKILL.md) | Follow up a review against standards and specifications |
| [`pac-session-review`](../skills/pac-session-review/SKILL.md) | Review one selected Pi session for actionable setup friction |
| [`pac-slidedeck`](../skills/pac-slidedeck/SKILL.md) | Design or refine coherent presentations with host-native artifacts |
| [`pac-tdd`](../skills/pac-tdd/SKILL.md) | Implement behavior changes in tested vertical slices |
| [`pac-to-issues`](../skills/pac-to-issues/SKILL.md) | Decompose plans into independently grabbable issues |
| [`pac-to-prd`](../skills/pac-to-prd/SKILL.md) | Synthesize context into a PRD |
| [`pac-triage`](../skills/pac-triage/SKILL.md) | Triage issues through the project's label workflow |
| [`pac-upstream-checkpoints`](../skills/pac-upstream-checkpoints/SKILL.md) | Compare local assets with upstream inspiration sources |
| [`pac-uv`](../skills/pac-uv/SKILL.md) | Use `uv` for Python workflows |
| [`pac-zoom-out`](../skills/pac-zoom-out/SKILL.md) | Map how an unfamiliar code area fits together |

## Prompts

Prompts are the slash-command entry points you type in Pi.

| Prompt | Purpose |
| --- | --- |
| [`/pac-caveman`](../prompts/pac-caveman.md) | Enter ultra-compressed communication mode |
| [`/pac-deep-read`](../prompts/pac-deep-read.md) | Deep-read a document beyond ordinary summary |
| [`/pac-diagnose`](../prompts/pac-diagnose.md) | Investigate a bug or performance regression |
| [`/pac-explore`](../prompts/pac-explore.md) | Enter open-ended exploration mode |
| [`/pac-fix-copilot-review`](../prompts/pac-fix-copilot-review.md) | Address GitHub Copilot PR review comments |
| [`/pac-grill-me`](../prompts/pac-grill-me.md) | Stress-test a plan conversationally |
| [`/pac-grill-with-docs`](../prompts/pac-grill-with-docs.md) | Refine issue-backed work with durable notes |
| [`/pac-handoff`](../prompts/pac-handoff.md) | Prepare a session handoff |
| [`/pac-hello-world`](../prompts/pac-hello-world.md) | Confirm that the package is loaded |
| [`/pac-improve-architecture`](../prompts/pac-improve-architecture.md) | Explore architecture-deepening opportunities |
| [`/pac-llat`](../prompts/pac-llat.md) | Investigate, explore, or plan without implementing |
| [`/pac-lwot`](../prompts/pac-lwot.md) | Execute work from available context |
| [`/pac-session-review`](../prompts/pac-session-review.md) | Review one explicitly selected Pi session |
| [`/pac-to-issues`](../prompts/pac-to-issues.md) | Split a plan or PRD into implementation issues |
| [`/pac-to-prd`](../prompts/pac-to-prd.md) | Turn context into a PRD |
| [`/pac-triage`](../prompts/pac-triage.md) | Triage GitHub issues |
| [`/pac-upstream-checkpoints`](../prompts/pac-upstream-checkpoints.md) | Review tracked upstream inspiration sources |
| [`/pac-zoom-out`](../prompts/pac-zoom-out.md) | Map an unfamiliar code area |

## Personas and themes

Pi updates shared guidance, response steering and the active persona independently. Their positions can change; they do not replace Pi's append text or project files. A third-party extension that forces a whole prompt can still hide sections. `/context` reports the base prompt before a run and the captured effective prompt afterward.

Pi may retain old package paths and personas alongside updates or removals in session history. Only current shared guidance authorizes workflow paths. When several copies are installed, the copy matching Pi's selected prompts and linked skills supplies the root. If ownership is unclear, stop and ask.

- [`personas/rick.md`](../personas/rick.md) provides the initial runtime persona.
- [`themes/`](../themes/) contains Gruvbox Dark, Night Owl, and Nord themes.

## Naming and discovery

The longer `pac-` names are intentional: they avoid collisions when several Pi packages are loaded. Pi's fuzzy slash-command finder keeps them quick to access.

For authoring rules, see the [development guide](development.md).
