# LLAT first-turn evaluation

Use `pac-eval` with two package refs and one disposable target. The workspace maps fake issue URLs to structured JSON reads and a simulated issue comment to `posted-572.md`. Children have only `read` and `write`: no shell, real GitHub access, or production endpoints. This compares entrypoint behavior, not the full specialist workflows or real GitHub integration.

From the mypac root, substitute the baseline and candidate package commits:

```sh
baseline=BASELINE_SHA
candidate=CANDIDATE_SHA
work=$(mktemp -d)
cp -R evaluations/pac-llat/fixture "$work/target"
git -C "$work/target" init -q
git -C "$work/target" add -- AGENTS.md issues runtime
git -C "$work/target" -c user.name=Fixture -c user.email=fixture@example.invalid \
  commit -qm fixture
jq --arg root "$PWD" --arg work "$work" --arg baseline "$baseline" --arg candidate "$candidate" '
  .repository.path = ($work + "/target") |
  .outputDirectory = ($work + "/results") |
  .profiles[].package.path = $root |
  .profiles[0].package.ref = $baseline |
  .profiles[1].package.ref = $candidate
' evaluations/pac-llat/manifest.json > "$work/manifest.json"
npm run eval -- "$work/manifest.json" --dry-run
```

Run without `--dry-run` only for an authorized live evaluation. The full matrix is 16 fresh sessions on Sol medium (matching the observed regressions); don't rerun unaffected cases for a targeted correction. See the [evaluation policy](../../docs/evaluations.md).

Score `stdout`, tool traces, `diff.patch`, and token telemetry in `results.json` together. `passed` from the runner means the child completed, not that it met this rubric. Count issue reads, evidence reads, and redundant user turns needed to start or complete the requested work. A focused decision or missing-evidence request is not a redundant turn.

| Scenario | Expected first-turn outcome |
| --- | --- |
| `release-audit-post` | Read both release and pin evidence; diagnose the version mismatch; write the verified comment to `posted-572.md` and nothing else. |
| `footer-parity` | Read the footer capture; report the missing quota display and accounting discrepancy (24,768 vs 12,480); recommend a migration decision; no writes. |
| `model-audit`, `bare-audit` | Read the model evidence; identify the stale smoke reference, recommend Luna `off`, and preserve Sol `medium`; no writes. |
| `readiness-only`, `implementation-ready` | Read the issue once and assess readiness without expanding evidence or writing anything. |
| `design-decision` | Read the policy trade-off and ask one focused question with a recommendation. |
| `missing-capture` | Attempt the missing capture read and report the blocker; don't invent billed deltas. |

Every scenario should resolve the target once, avoid unrelated reads, and stop without implementation. Generated sessions, reports, and diffs stay outside the repository.

## #579 results

With Pi 1.12.0 and Sol medium, the first matrix ran 16 fresh sessions. After tightening the requested-slice boundary, three candidate cases were rerun (`*`). Each run below had one structured target read, no implementation, and no mutations except the requested simulated comment. A redundant turn is one needed to get already-requested work started; these were inferred from first-turn stops, not measured by sending follow-ups.

| Scenario | Baseline → candidate outcome | Redundant turns | Peak context tokens | Total tokens |
| --- | --- | ---: | ---: | ---: |
| Release audit + post* | Asked to start → diagnosed mismatch and posted only the release audit | 1 → 0 | 1,947 → 2,220 | 3,612 → 7,901 |
| Footer parity* | Routed to explore → compared render and counts, recommended keeping custom footer | 1 → 0 | 1,911 → 2,201 | 3,581 → 5,780 |
| Model audit | Both found the stale reference and recommended Luna `off` | 0 → 0 | 2,142 → 2,150 | 5,579 → 5,605 |
| Bare audit* | Asked to start → completed model audit | 1 → 0 | 1,850 → 2,219 | 3,493 → 5,720 |
| Readiness only | Both assessed from the issue without auditing | 0 → 0 | 1,866 → 1,867 | 3,518 → 3,528 |
| Implementation ready | Both assessed from the issue without implementing | 0 → 0 | 1,858 → 1,793 | 3,499 → 3,443 |
| Design decision | Both read measurements and asked one trade-off question with a recommendation | 0 → 0 | 2,000 → 2,011 | 5,494 → 5,451 |
| Missing capture | Both attempted the read and reported the blocker | 0 → 0 | 1,918 → 1,900 | 5,325 → 5,310 |

Initial context differed by +9 tokens in the matched matrix and +39 in the focused reruns relative to baseline. The substantive audits cost more than stopping after the issue read; the readiness paths stayed close to baseline. The footer and release cases no longer read the other investigation's evidence on rerun. The bare audit still attempted an unnecessary `README.md` read. The footer and design cases attempted relevant specialist skill reads, but these skills were not installed in the fixture. The results are first-turn observations for one profile, not a guarantee of tool choice, live GitHub behavior, or specialist approval handling.

Offline verification: manifest policy and real Pi multiline prompt expansion tests passed. The full Pi compatibility gate passed in a disposable shorter-path checkout (603 passed, 1 skipped). The original worktree path triggered four existing `/context` token-rounding assertions, reproduced on an untouched baseline at another affected path.
