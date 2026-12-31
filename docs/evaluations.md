# Local Pi evaluations

`pac-eval` runs every scenario/profile pair in a fresh Pi session and disposable Git clone. Each invocation creates a fresh directory under `~/.pi/agent/evals/<evaluation-id>/`. The preview shows `run-XXXXXX` as a placeholder and reserves nothing. Use the final JSON result’s `outputDirectory` for the actual path.

The CLI finishes the full matrix, writes `results.json` and `report.html`, and prints the JSON summary to stdout. It exits 0 only if every run passed, or 1 if any run did not pass. Setup or output errors can stop execution before a summary is available.

To choose a destination, set `outputDirectory` in the manifest. Relative paths resolve from the manifest directory. Missing parents are created, but the final directory must not exist, even if empty. If two invocations request the same path, only one can create it. Choose a new path for retries. Keep output outside the target repository and invoking checkout.

## Manifest structure

Manifests are JSON validated against [`schemas/pac-eval-manifest.schema.json`](../schemas/pac-eval-manifest.schema.json). The maintained MVP example is [`evaluations/mvp-smoke/manifest.json`](../evaluations/mvp-smoke/manifest.json).

- `repository.path` and `repository.ref` select the target repository. The runner resolves the ref to one base SHA before launching children, so every run starts from equivalent state.
- `scenarios[]` defines an agent prompt, optional timeout, deterministic external verification commands, and files to retain as artifacts.
- `profiles[]` defines an exact `provider/model`, thinking level, and optional workflow, execution policy, or package variant.
- The matrix is the Cartesian product of scenarios and profiles.

## Model selection

Use exact `provider/model` IDs in active evaluation profiles. With the current Pi pin:

| Work | Model | Thinking |
| --- | --- | --- |
| Smoke tests and basic evaluations | `openai-codex/gpt-6-luna` | `off` (lowest supported) |
| Mixed workflow evaluations | `openai-codex/gpt-6-luna` | `medium` |
| Targeted evaluation of a demonstrated reasoning gap | `openai-codex/gpt-6.2-sol` | `medium` |

Default to one profile per suite. Add a comparison only when it answers a specific question; don't rerun a whole matrix to test one scenario. Regular automated tests use mocks or local providers, not live completions. Preserve historical evidence, intentional model-specific fixtures, and explicit model and thinking overrides.

On every Pi upgrade, audit active production and evaluation model references against the new pinned runtime and configured catalog. List models offline and check the supported thinking levels for each active ID with Pi's `getSupportedThinkingLevels(model)`; listing alone does not prove remote access. Dry-run any changed matrices before considering a live run.

```sh
node node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js --offline --list-models
```

## Profile variants

A profile can vary one or more of these inputs:

- **Model/thinking:** set `model` to an exact `provider/model` ID and `thinking` to a supported Pi level.
- **Workflow:** set `workflow` (for example, `/pac-lwot`) to prepend that command to the scenario prompt.
- **Package/ref:** set `package.path` and `package.ref` to evaluate resources from a particular package commit. The package ref is resolved before child execution and cloned separately from the target repository.
- **Prompt:** add package-relative files or directories to `package.resources.prompts`.
- **Skill:** add package-relative skill files or directories to `package.resources.skills`.
- **Extension:** add explicit extension entrypoints to `package.resources.extensions`. Automatic extension discovery remains disabled.

Before launching Pi, the runner checks only the listed resources in the checkout of the resolved package SHA. A workflow must match a declared template by filename: `/review` needs `review.md`, listed directly or in a listed directory (not a subdirectory). Missing, empty, or ambiguous templates cause a `runner_error` instead of sending a literal slash command. Omit `workflow` for plain prompts.

Use self-contained resources. The runner checks skill discovery and extension entrypoint paths, not transitive imports or runtime behavior. It does not install package dependencies or run installation scripts.

## Execution policies

The default restricted policy gives a child only `read`, `edit`, `write`, `grep`, `find`, and `ls`. It is suitable for narrow repository edits such as the MVP smoke scenario.

Trusted implementation evaluations may opt into an explicit built-in tool allowlist:

```json
{
  "execution": {
    "tools": ["read", "bash", "edit", "write", "grep", "find", "ls"]
  }
}
```

The runner rejects a source checkout with a managed Codex repository default before cloning, copying auth or launching Pi. Children do not inherit `MYPAC_MANAGED_CODEX`, named stores or global account defaults. A named login is not evaluation auth. See [managed Codex accounts](integrations.md#managed-codex-accounts-opt-in).

Treat elevated tools and selected package resources as explicit trusted-evaluation policy, not defaults. Every child receives a disposable `HOME`, Pi config directory, repository clone, and fresh session directory. The runner copies only Pi authentication/model-catalog files needed for model access, strips common publication credentials, removes Git remotes, and never pushes, publishes, merges, or calls GitHub. Verification commands are trusted manifest input and run directly without a shell.

## Dry-run and execution

Preview the resolved matrix without a model call:

```sh
npm run eval -- evaluations/mvp-smoke/manifest.json --dry-run
```

Confirm the printed scenarios, profiles, requested model/thinking values, tools, and `totalRuns` before execution. Then run the same manifest:

```sh
npm run eval -- evaluations/mvp-smoke/manifest.json
```

The execution plan is printed before launch. Each child run retains normalized status, resolved refs/SHAs, requested and actual configuration, available telemetry, external-verification results, git status/diff/commits, stdout/stderr, session metadata, timing, and requested artifacts. `diff.patch` is the authoritative final-change artifact: it compares the resolved evaluation base SHA with the final working tree, so it includes committed, staged, unstaged, and non-ignored untracked changes. `commits.txt` is optional supporting history for commits created after the base; an empty commit history does not imply an empty final diff. Git capture failures mark the run as `runner_error` rather than emitting a successful-looking empty patch. Disposable repository, package, home, and Pi config clones are removed after evidence capture.

A run is `passed` only if the child exits successfully, the session records an assistant turn, the configuration matches, and any configured verifiers pass. A zero exit without an assistant turn is `missing_execution`; a final assistant error or abort is `execution_failed`. Verifiers are optional and cannot override either failure. Neither a passing run nor a passing verifier grades response quality; that requires human review.

Other statuses are `child_failed`, `timed_out`, `configuration_mismatch`, `verification_failed`, and `runner_error`. Missing telemetry or pricing remains explicitly unknown; it is never converted to zero.

## Results and report

The primary cost metric is **API-equivalent token value**: what the consumed tokens would cost at public API rates, not subscription charges or an invoice. Pi 1.5.0 already calculates this for `openai-codex`; existing nonzero catalog estimates are used unchanged. For subscription records with billed amounts (including explicit zero) or missing cost, known Codex models use Pi's built-in catalog and `calculateCost`, including cache and long-context pricing. Copilot retains only the existing targeted Claude market fallback. No additional model rates or external pricing service are introduced.

Cost buckets distinguish provider-reported (`totalFromProvider: true`), catalog/market-estimated, and unknown-provenance amounts. When reliable subscription pricing is available, its API estimate supplies the total rather than the billed amount; a provider-reported zero can remain in `reported` alongside a nonzero estimate without double counting. Unsupported models are not assigned invented rates: existing provider/historical amounts are retained as recorded values, not verified API equivalents, and missing cost remains `null`. Historical nonzero catalog/unknown amounts are not repriced, and session files are never rewritten.

Schema version 1 adds an optional `telemetry.cost.unknown` bucket; newly collected results always include it. `total` sums the available `reported`, `estimated`, and `unknown` amounts without double counting. Older results without this bucket remain readable: their old `reported` amounts are treated as unknown provenance when building or rendering reports, while totals and stored files are preserved. Reports do not imply that provider-reported amounts equal an invoice or that mixed totals are wholly billed.

The evaluation output directory contains:

- `results.json`: canonical machine-readable matrix, run outcomes, telemetry, warnings, evidence, and local retained-artifact references.
- `report.html`: self-contained comparison UI with no embedded transcripts. Open it directly from disk in a browser.
- `runs/<scenario>/<profile>/`: retained per-run evidence and requested artifacts, including the base-to-final-worktree `diff.patch` and optional `commits.txt` history.

Regenerate HTML using only canonical results (no Pi session or repository access is required):

```sh
# Set output to the outputDirectory printed by the run.
npm run eval -- --report "$output/results.json"
```

An optional second path writes elsewhere:

```sh
npm run eval -- --report "$output/results.json" /tmp/mvp-smoke-report.html
```

Do not copy or commit generated `results.json`, `report.html`, sessions, logs, diffs, or other live evaluation artifacts into this repository.

## Add a deterministic scenario

1. Add one scenario with a narrow prompt and an objectively verifiable outcome.
2. Add a repository-owned verifier that exits nonzero for missing, incorrect, or extraneous changes. When regression coverage is required, preferably prove candidate tests pass against the candidate implementation and fail against the baseline; self-test plausible false positives such as comment-only coverage, partial fixes, or symptom-only fixes where relevant.
3. Keep the action quick, side-effect free, and safe to repeat from equivalent base state.
4. Declare only useful retained artifacts; generated files still belong in the external evaluation output.
5. Add a behavior-level test for the manifest matrix and verifier.
6. Dry-run first, then execute only the intended matrix.

The MVP `exact-repository-edit` scenario demonstrates this path: Pi must create one exact file using repository tools, while `verify.mjs` checks both its bytes and that it is the only repository change. It is intentionally one tracer bullet, not a benchmark suite.
