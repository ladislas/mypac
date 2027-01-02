# Fixup and history-rewrite workflows

Apply [pac-commit](SKILL.md) policy, verification, staging, hook and reporting rules throughout.

## Determine what is authorized

- **Append:** A requested `fixup!` or `amend!` adds a child of HEAD. Neither changes the target. For a fixup-only request, verify and report the new commit and stop.
- **Publish:** “Fixup and push” authorizes creation and an ordinary push to the intended working branch. Honor existing explicit grants within their scope (including `/pac-lwot` delivery for actionable GitHub work). Narrower instructions such as “local only” and stronger repository restrictions take precedence.
- **Rewrite:** `git commit --amend` replaces HEAD immediately. Autosquash rebases and other history rewrites also require explicit authorization for that operation and range. Neither append nor push permission supplies it. Clarify an ambiguous “amend” before acting.
- **Force push:** Requires separate explicit authorization. In mypac only the user may force push, even after an authorized rewrite.

## Check eligibility before editing, staging or committing

1. Verify the repository, actual default and protected branches, current working branch and intended base. For PR work, match the open PR's head repository and branch to the checkout and verify its current head SHA equals or is an ancestor of local HEAD. Inspect any local commits ahead of it. Stop on a wrong, detached, default or protected working branch or uncertain PR identity.
2. Inspect `git log --oneline <base>..HEAD` and `git show <sha>`. Resolve one commit that introduced the change being corrected. Confirm it is an ancestor of HEAD in the intended work and outside the base, default, protected and unrelated shared history. Check relevant refs with `git branch -a --contains <sha>` using current evidence. Reachability alone is not proof of scope.
3. With those checks satisfied, a local-only commit or a commit already published on that same PR branch is eligible. If the target is ambiguous, ineligible or unverified, stop before mutation and report why. Ask for clarification when needed; never substitute a convenient commit or assume rewrite permission cures ineligibility.

## Append and verify

Inspect `git status --short`, `git diff --cached` and `git diff` before editing. Recheck the target and scope before committing if the branch or evidence changes. Preserve unrelated work and the original staged/unstaged split. Stop if overlapping edits or an unmerged index prevent safe isolation.

- **Correction:** Verify the fix, stage only its explicit paths or hunks and inspect the staged diff. Use `git commit --fixup=<sha>` only when the index contains just the correction. With unrelated staged files, `git commit --only --fixup=<sha> -- <paths>` takes **whole working-tree files**; use it only if every change in those paths belongs to the fix. Otherwise stop if you cannot isolate the correction safely.
- **Message-only reword:** Use `git commit --fixup=reword:<sha>` and edit the replacement message beneath the generated `amend!` subject. This ignores staged changes. The replacement takes effect only on a later autosquash.

Keep Git's generated subject, not a gitmoji replacement. Let hooks run. Check `git show --format=fuller HEAD`, parent, status and both diffs against the original state. Verify only the intended change was committed and unrelated work is intact. Report each commit and target SHA. Keep different targets and logical units separate.

## Publish only within scope

Verify the destination repository and ref, current remote head and all outgoing commits. Push only authorized work to the confirmed working branch with an ordinary fast-forward push (or authorized new branch creation). Verify the remote head against the intended local SHA. On divergence, rejection or failed verification, stop and report the blocker; do not infer permission to rebase, amend or force push. For authorized PR delivery follow [PR_DELIVERY.md](PR_DELIVERY.md).

## Authorized rewrites only

Before rewriting, verify the exact range, clean worktree, branch policy and authorization for any affected published history. For autosquash, inspect the plan from `git rebase -i --autosquash <sha>^` starting at the earliest intended target. Confirm each marker maps to the intended commit, especially with duplicate subjects; abort an unexpected plan. Multiple fixups can share one authorized autosquash.

Verify the resulting history, diff and worktree. Rewrite permission does not authorize publication. If publication requires force, stop and follow repository policy for user handoff.
