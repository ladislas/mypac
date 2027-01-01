# pac-worktree

Open parallel Pi workspaces in new iTerm windows. Worktrunk owns worktrees and setup hooks. Pi owns persisted conversations. The original Pi session keeps its directory and editor.

## Commands

| Command | Opens |
| --- | --- |
| `/pac-worktree` | Issue / PR / Scratch / Branch / Open / List / Status menu |
| `/pac-worktree 577` | Issue or PR from the current GitHub repository |
| `/pac-worktree pr 578` | Explicit PR number (or PR URL) |
| `/pac-worktree https://github.com/ladislas/mypac/issues/577` | Issue or PR matching the URL; other repositories are rejected |
| `/pac-worktree 577 --type bugfix` | Issue; choose `feature`, `bugfix`, or `release` for a new branch |
| `/pac-worktree scratch [short-name]` | Fresh, unpublished experiment from the latest remote default branch |
| `/pac-worktree branch <name>` | Explicit branch workspace |
| `/pac-worktree open` | Existing Worktrunk workspace, selected by branch, path and status |
| `/pac-worktree list` or `status` | Read-only Worktrunk summary |

New issue workspaces use `ladislas/<type>/<issue-number>`. Scratch names use `ladislas/feature/scratch-<name>`; omit the name to generate one. Scratch requires an authoritative default on `origin` (or the sole configured remote) and refuses an already-used name. Worktrunk creates paths for short-format issue branches and scratch branches under `<primary-repo-path>.worktrees/`, with basenames like `ladislas-feature-577`. This includes new checkouts of existing local or published short-format branches. Existing worktrees keep their actual paths and legacy branch names keep the configured Worktrunk layout.

Issue numbers match exact numeric or legacy `-topic`/`_topic` branch names and explicit GitHub branch or PR associations, not titles. If several branches match, select one with `branch <name>` or use the PR directly. Same-repository PRs use their exact head ref; a remote-only head is fetched and checked out as a tracking branch. Fork PRs aren't supported. Existing local branches are never reset, merged, rebased or fast-forwarded by the launcher; it reports differences from published heads instead.

## Start or restore a Pi session

A new issue or PR worktree starts with an **editable, unsent** `/pac-lwot <canonical URL>` draft. New scratch and ordinary branch worktrees start with a blank editor. Existing worktrees start blank if they have no history. Otherwise, choose to continue the most recent session, pick a previous session, or start a new one.

Skip the reopen question by appending `--continue`, `--resume`, or `--new` to an issue/PR target, `branch <name>` or `open` (for example, `/pac-worktree open --resume`). Newly created worktrees always start fresh. The native `--resume` picker starts on sessions for the selected directory; don't switch it to all projects unless you intend to change directories. Avoid opening a session that's already running elsewhere: the pinned Pi runtime doesn't expose a session-use lock. Closing a window leaves the worktree and persisted history in place; it doesn't save unsent editor text or resume interrupted requests.

## Submit in one step

`/pac-lwot-worktree 577` opens a **fresh** conversation in the selected workspace and submits `/pac-lwot` at most once instead of preparing a draft. You can paste a quoted multiline handoff:

```text
/pac-lwot-worktree "
https://github.com/ladislas/mypac/issues/577
Additional context and implementation instructions.
"
```

This authorizes the submitted `/pac-lwot` workflow under its existing scope and publication contract. `/pac-worktree` does not. The child uses ordinary Pi configuration and project trust; auto-submission stops if the child can't resolve `/pac-lwot` to a prompt template. Nothing is replayed on resume or reload.

## Requirements and recovery

Use authenticated `gh` for GitHub targets, Worktrunk for worktree and hook management, and Pi on your shell's `PATH`. Before creating a worktree the extension checks Worktrunk's hook approval state. If approval is required, review with `wt config approvals list`, approve explicitly with `wt config approvals add`, then retry. Setup hooks run normally; the extension never passes `--yes`.

Launch progress appears above the editor. Each result gets its own transcript entry, without entering model context. Results restore with saved Pi sessions; Pi 1.12.0 does not save a session that has never had a conversation.

On macOS with iTerm2, both commands start Pi immediately. When Pi exits (including via Ctrl+C), the same window opens an interactive zsh prompt in the selected worktree. An interrupt that only cancels a turn leaves Pi in control. Run `git status`, restart `pi` without replaying the handoff, or type `exit` to end the shell session. Your iTerm2 profile controls whether the window closes.

If automatic launch fails or is unsupported, run the supplied one-line command in your existing shell. It starts Pi in the retained worktree with the requested session mode or handoff, then returns to your original shell.

For `/pac-lwot-worktree`, use the recovery command **within five minutes of the original launch attempt**. It shares a single-use ID with automatic launch, so even after a timeout only one window can submit. The prompt stays in a private temporary file outside the worktree until claimed. Later one-step launches clean up expired files.

If a window closes before claiming the ID, the original deadline still applies. Once claimed, Escape, interruption or a failed send won't make it reusable. Check whether work already started before running `/pac-lwot-worktree 577` again after expiry or failure: each explicit retry authorizes a separate submission, even with identical arguments.

For maintainers, run the focused tests with `node --experimental-strip-types --test extensions/pac-worktree/*.test.mjs`. The Worktrunk fixture requires `wt` 0.86.0. On macOS, the runtime tests use an offline model and a pseudo-terminal. For the optional GUI check, use an isolated iTerm2 instance with a disposable profile named `pac-worktree-fixture` set to close sessions on exit. Set `PAC_WORKTREE_TEST_ITERM=1` to run the fixture there instead.
