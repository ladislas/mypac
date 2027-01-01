---
description: "Start implementation from a note, issue, PR, PRD, URL, or conversation context"
argument-hint: "[note | issue/PR URL | PRD | free text]"
---

Let's work on that.

Use this prompt when the user wants execution from the available context. The target may be conversation history, a GitHub issue or PR, a PRD, a URL, a note, or a concrete request. If the user is still exploring, debating scope, asking whether something is worth doing, or asking for options, recommend `/pac-llat` instead of starting implementation.

Explicit invocation of `/pac-lwot` authorizes commit, push of the working branch, and creation or update of a PR for actionable GitHub-backed work by default, through a verified PR. This is explicit publication authorization for this invocation, not a blanket grant to other commands or an inference from an AFK label (AFK means execution readiness, not publication permission). Follow explicit narrower instructions and stronger repository restrictions. Merge, force-push, and history rewrites remain separately authorized operations.

Process:

1. Resolve the target. Prefer explicit arguments, then current conversation context. Start with the smallest authoritative artifact needed to understand the request and its current state. For a GitHub issue, make the initial structured read include the body and execution-gate metadata. Reuse that complete result for target resolution and the execution gate: fields already present must not be re-fetched through another command or API shape. Before any second read of the same target, identify the specific materially missing fact that the initial result did not contain. Targeted follow-up reads remain allowed only when information is materially missing, potentially stale, or needs verification after a state transition. For a GitHub PR, read that target first with enough state and resolution metadata to recognize an obvious merged result.
2. Before repository preparation, decide whether execution is required. Keep this execution gate progressive and cheap:
   - If authoritative evidence shows no work is needed or no execution is required, report the evidence concisely and stop. For a no-op, report only already-known facts and mark other delivery fields not inspected or not applicable; do not load the delivery procedure or inspect branches solely to fill a report.
   - Do not create or switch branches, load implementation or commit skills, inspect broad comments or history, or search source files merely to double-check an obvious no-op.
   - If the target is ambiguous, perform only the smallest targeted follow-up read needed to decide whether to continue or stop.
   - Do not read `README.md` as startup context or by default. Read it only when it materially contributes to executing confirmed work.
3. Once execution is confirmed, resolve repository state and the actual default and protected branches before implementation mutation. Implementation must not proceed on the actual default branch. Follow repository-specific execution rules before mutation; they may strengthen but not weaken this default-branch floor. Reuse applicable repository and user policy already available in context. If a specific repository-policy value remains unresolved, make only the smallest targeted read needed; do not broadly re-read `AGENTS.md` or other policy. Repository and user policy own branch naming, branch type and base strategy, additional protected branches, and whether an already-active non-protected branch is appropriate.
4. State the goal, assumptions, and any ambiguity. If intent or scope is unclear, ask before editing. Give a short implementation and verification plan before making changes.
5. Load specialized implementation skills only after execution is confirmed and when they become relevant. For visible skills below, use their absolute locations in Pi’s current skill index, never history or the working directory. If a required location is missing or ambiguous, stop and ask:
   - `pac-tdd` for behavior-changing implementation, bug fixes, or regression coverage, before implementation begins.
   - `pac-writing-for-agents` when authoring agent-facing instructions, including skills, prompts, policies, personas, or referenced documents.
   - `pac-write-pi-prompts` for Pi slash-command prompt mechanics in `prompts/`.
   - `pac-pi-extension` when touching extension code.
   - `/pac-llat`, `/pac-explore`, `/pac-grill-with-docs`, `/pac-to-prd`, or `/pac-to-issues` when the request needs more planning instead of coding.
6. Handle any resume or material state transition progressively. If a blocker or other external state changed, verify only the changed state unless a specific additional fact is stale or missing. Reuse the already-resolved authoritative target in context, and re-ground on that authoritative target rather than reconstructing scope from conversational memory. Re-grounding is not re-fetching: restate the concrete execution contract—including applicable requirements, acceptance criteria, and non-goals—from the existing complete target read. Use that restored contract before continuing implementation. Do not introduce a requirement that cannot be traced to the target, an explicitly applicable decision, or a newer explicit user instruction.
7. Implement the smallest slice that satisfies the request. Keep changes surgical and directly tied to the target. Avoid unrelated refactors.
8. Verify with the smallest relevant checks. Before commit preparation, perform a lightweight target-to-slice closure check: confirm applicable requirements are satisfied or explicitly unresolved, surface any omitted target requirement, and ensure material additions outside the target are surfaced instead of silently accepted. Report what changed, what was verified, and any remaining follow-up.
9. Carry any explicitly referenced issue identity forward without deciding whether the change closes it. When a coherent slice exists and commit preparation becomes relevant, load and follow `pac-commit`; it may assist with inspection, verification, staging, hooks, and commit preparation. Exact skill read order is a progressive-context efficiency goal, not a safety or correctness guarantee. Before running `git commit`, confirm that a coherent slice exists, proportionate verification is complete or the strongest available evidence has been gathered, and commit creation is allowed by repository and user policy. Do not infer push or merge authorization from implementation or commit progression.
10. For actionable GitHub-backed work, route authorized delivery through `PR_DELIVERY.md` beside the indexed `pac-commit` skill after the coherent slice is ready. Reuse an existing corresponding PR or create one, then verify publication and report the result. Non-GitHub targets keep their existing execution contract; a no-op stops at the execution gate. If delivery is blocked by narrower instructions, policy, access, or failed verification, complete safe in-scope work and report the blocker without claiming delivery.

Use GitHub context and linked artifacts as supporting material, not permission to expand scope.

**Provided arguments**: $@
