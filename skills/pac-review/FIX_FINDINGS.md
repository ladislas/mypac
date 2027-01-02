# Fix Review Findings

Load this reference only when the user requests applying review findings, including through `/pac-fix-copilot-review`. It is not review-time context.

## Committed changes

For each independent finding:

1. Before editing, use `git blame -L <start>,<end> -- <file>` and the diff to identify the commit that introduced the defect.
2. Load [pac-commit](../pac-commit/SKILL.md) and follow [FIXUP.md](../pac-commit/FIXUP.md) now for authorization and target eligibility, then throughout staging, commit and any authorized publication.
3. Apply and verify the smallest fix; follow [pac-tdd](../pac-tdd/SKILL.md) for behavior-changing fixes.
4. Create one atomic fixup per finding and target. Never combine different blame targets.

## Uncommitted changes

When the reviewed change has no prior commit to target, inspect its index/worktree split before editing:

```bash
git status --porcelain
git diff --staged -- <file>
git diff -- <file>
```

A file with both staged and unstaged changes is partially staged. Preserve the original staged/unstaged intent and unrelated edits: leave the index unchanged and apply only the requested fix to the working tree. Do not stage a reviewed baseline, reset, restore, or stash user changes. This applies to wholly staged, wholly unstaged, partially staged, and untracked files; a fix to staged code remains an unstaged delta against the original index. Do not create a fixup commit.

Before editing, retain the original staged diff and relevant working-tree contents/diff for comparison. If an unmerged index, overlapping user edits, or another ambiguous state prevents safe preservation, stop and ask the user how to proceed before changing anything. Do not silently choose a staging boundary.

After fixing, verify the staged diff is unchanged and the working-tree delta contains only the intended fix while preserving unrelated edits (including untracked files). Report the verification and that fixes remain unstaged; do not claim the original reviewed baseline was staged.

## Report

Report each fix, verification, fixup and target SHA or the staged/unstaged state of uncommitted work. Distinguish local fixes from verified publication and report blockers. Continue only within the caller's authorization. Never force push from this workflow.
