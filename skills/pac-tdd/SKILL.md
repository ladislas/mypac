---
name: pac-tdd
description: "Guide pragmatic test-driven implementation through small vertical slices. Use when implementing behavior-changing features or bug fixes, especially when tests, regression coverage, red-green-refactor, tracer bullets, or public-interface testing are relevant."
license: MIT
compatibility: Pi coding agent
metadata:
  author: mypac
  stage: shared
---

# Pragmatic TDD

## Choose verification first

Verify every change. Name the observable outcome and the smallest check that could expose a mistake. Choose by risk, not by whether the diff includes a test:

- Run existing coverage when it already exercises the changed path and would catch the failure.
- Use a one-off probe for a transient question, such as whether a removal is complete. Record what you tried and observed.
- Add permanent coverage for a lasting gap. Before adding or retaining a test, ask: What behavior do we own beyond this issue? What plausible regression would this catch that other checks miss? Is that protection worth the setup, runtime and upkeep? When behavior changes, update or retire obsolete expectations without losing still-required guarantees.

See [tests.md](tests.md) for borderline cases. If a check fails unexpectedly, investigate rather than weakening the expectation. Report any verification gap.

## Work in vertical slices

For new behavior or a reproducible bug that warrants new coverage, default to red-green-refactor. Start with the smallest path through the real interface:

1. **Red:** Write one focused test. Watch it fail for the expected reason when practical.
2. **Green:** Make the smallest change that passes it.
3. **Refactor:** Clean up within the proven behavior and rerun relevant checks before the next slice.

## Test shape

Wording-only instruction edits need no new tests by default. Static instruction-source checks must identify a machine-enforced invariant (such as loader metadata, reference validity, or argument interpolation) or an explicitly required template format, and be labeled as structural checks—not agent behavior. Claims that an agent follows instructions require agent execution/evaluation evidence; vocabulary matches cannot establish that behavior.

Default to behavior-level tests through public interfaces. A good test should still pass after an internal refactor when behavior is unchanged.

Use focused internal unit tests only when they are the simplest honest way to cover complex logic or a hard-to-reach legacy seam. If you do, name the reason.

Load deeper notes when relevant:

- [tests.md](tests.md) — choosing behavior-level tests and avoiding implementation-detail assertions
- [mocking.md](mocking.md) — mocking only at real system boundaries
- [refactoring.md](refactoring.md) — safe cleanup once tests are green
- [deep-modules.md](deep-modules.md) — shaping testable modules with small interfaces and deep implementations
- [interface-design.md](interface-design.md) — designing public seams that are easy to exercise

## Bug-fix handoff from `pac-diagnose`

Use `pac-diagnose` to isolate the bug and find a reliable reproduction. Apply the same selection rule: an existing failing test can supply red. Otherwise turn the repro into a regression test when it adds durable protection, or replay the probe before and after the fix.

## Commit and report

Commit coherent verified slices, not individual red-green steps. Report the behavior checked, evidence and results, why the chosen coverage suffices, and any remaining work.
