---
name: pac-commit
description: Plan or create repository-compliant commits and choose issue links. Load immediately for standalone commit, split, fixup, amend, reword, commit-planning or PR-finalization requests. During implementation, load when commit preparation becomes relevant, even before verification is complete.
license: MIT
compatibility: Git repository; gitmoji CLI is optional.
metadata:
  author: mypac
  stage: shared
---

# Create repository-compliant commits

Loading this skill can help with inspection and verification. It does not authorize a commit. For planning only, propose the grouping and messages without changing Git state. For PR finalization alone, assess the existing commits and skip commit creation.

## Resolve permission and policy

Use the user instructions and repository rules already in context. If a required value is missing (such as signing, checks or branch protection), identify it and consult the smallest authoritative source. Don't reload `AGENTS.md` just because this skill loaded. Local rules replace package defaults. If applicable instructions still conflict, stop the affected action and ask.

Explicit `/pac-lwot` invocation authorizes commits, a working-branch push and PR creation or update for actionable GitHub-backed work. AFK means ready for independent execution, not permission to publish. Honor existing grants without asking again, subject to narrower instructions and stronger restrictions. If commits are forbidden or deferred for review, report the rule and stop the commit procedure.

For a fixup (including review repair), reword, amendment, autosquash or other rewrite, follow [FIXUP.md](FIXUP.md) **before mutation** for authorization, target eligibility and mechanics. Appending a fixup does not authorize rewriting its target.

## Identify one coherent change

Resolve the actual default and other protected branches. Check `git branch --show-current`, `git status`, `git diff --cached` and `git diff`. Never commit on a default or protected branch. For ordinary work, switch to or create a suitable working branch under local policy and recheck state if needed.

Use requested paths or globs to bound the work. Carry known issue numbers forward without guessing or deciding closure yet. Exclude unrelated work, even if staged. If the requested changes span unrelated groups, propose a split and wait for approval. Ask about unclear membership. Make one commit per meaningful, verified change, not per file.

## Stage and verify each change

Stage explicit paths or hunks. Inspect the staged file list and diff against the intended change. A plain `git commit` includes the entire index. Preserve unrelated work and its staged/unstaged split.

For an ordinary commit with unrelated staged files, `git commit --only -- <paths>` takes **whole working-tree files**, not just staged hunks. Use it only if `git diff HEAD -- <paths>` shows every change in those files belongs in the commit. Stop if you can't isolate the change safely.

Run proportionate verification and all mandatory repository checks, reusing current results. Check that the evidence covers what will actually be committed, especially with partially staged files. If checks change files, inspect both diffs again, stage only intended updates and repeat affected checks.

## Choose the message and issue link

For messages you compose, follow user and repository rules first. Only if the convention is unresolved, sample a few recent subjects (`git log -5 --format=%s`) and follow a clear pattern. If neither source resolves the format, use the mypac fallback:

```text
<emoji> <type>(<scope>): <summary>
```

Use one emoji and a conventional type for the primary impact, e.g. `✨ feat(auth): Add user authentication system`. Keep the scope short and lowercase or omit it and its parentheses. Use a concise imperative summary without a final period. Only if the chosen format uses gitmoji **and** the choice is unclear, consult [GITMOJI.md](GITMOJI.md). No CLI is required.

Use a body for issue links, rationale, tradeoffs, verification or migration notes as needed. Use separate `-m` arguments or a message file, not literal `\n` in a quoted argument. Add sign-offs only when required by repository policy.

Decide linkage against the resolved issue scope when the change is ready. Unless local policy differs:

- Use `Refs #N` in the commit body for intermediate or supporting work that leaves requirements, decisions or defects outstanding.
- Use `Closes #N` in the body of the **completing commit** when the issue is fully resolved and all locally available checks pass. Earlier commits use `Refs #N`. Don't rely on a PR description to close the issue.
- If only normal hosted checks that require publication remain, use `Closes #N` even while they're pending. A known failure is not pending: block merge and address it. Ask if completeness remains materially ambiguous.

## Commit and check the result

Before `git commit`, confirm the selected content is one coherent change, you've completed proportionate verification or gathered the strongest available evidence, and both user and repository policy permit committing. Let hooks run; never use `--no-verify` or otherwise bypass them.

Check `HEAD`, status and both diffs against the intended change and original unrelated work. Report a failed hook and fix it or stop. If a hook changes state, recheck scope, verification and issue linkage before retrying or claiming completion. If a commit already exists, don't silently amend or repeat it.

For local work, report each commit's hash and subject, intentionally uncommitted files and any blocker.

## Publish only when authorized

For authorized GitHub PR delivery, follow [PR_DELIVERY.md](PR_DELIVERY.md) for publication, remote verification and the final report. Apply the same issue-link decision to the PR. Skip this procedure for local-only work.

Push, merge, force-push and history rewrite each require explicit authorization; none follows from permission for another action. A user-only force-push rule remains binding even on request.
