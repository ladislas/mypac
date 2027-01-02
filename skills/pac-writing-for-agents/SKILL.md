---
name: pac-writing-for-agents
description: "Author and review agent-facing instructions when creating, editing, renaming or restructuring skills, Pi prompts, AGENTS.md, shared system instructions, personas or their supporting documents."
license: MIT
metadata:
  author: mypac
  stage: shared
---

# Writing for agents

Start with a decision the reader could get wrong. What should the agent do differently with this instruction than without it? Try a nearby case where taking that same action would be a mistake. Use the difference to write the rule, not as a form the agent has to fill out.

For skill discovery, metadata, layout or renames, read [Pi skill mechanics](SKILL-MECHANICS.md). For slash-command templates in `prompts/`, read [pac-write-pi-prompts](../pac-write-pi-prompts/SKILL.md). For extension implementation, use [pac-pi-extension](../pac-pi-extension/SKILL.md).

## What can the reader tell at that point?

Identify who's making the choice and walk a real request up to that point. A reader selecting a skill from the index can't rely on an exception buried in the skill body. A reader about to use a tool may also have project rules, an expanded command, earlier results and tool guidance. Compare what applies **together**, including any narrower user instruction.

If two situations look identical there but require different actions, stronger wording won't help. A queue's last-update time could reflect a reporter's reply or a bot's housekeeping. To require a reply after triage, allow a targeted check of author and timing against the triage note. If the listing must stay metadata-only, mark the reply unverified rather than treating activity as proof.

When writing a fallback, use the evidence already available or point to the smallest source that can resolve the uncertainty. Leave room for a supported, low-risk, reversible assumption. Reserve clarification for choices that could materially change scope, correctness, cost, permission or consequences. Reversibility doesn't grant permission.

## Who decides, and where does the rule belong?

Separate what the task calls for from what the user has authorized. Which actions are permitted here, and what would rule them out? A tool can enforce a restriction; its availability doesn't grant permission.

Shared guidance sets safety boundaries across repositories. Repository policy can strengthen them and supplies local values in place of package defaults. Prompts route requests; skills apply the resolved policy. Preserve persona voice without letting style change permissions. If applicable authorities still disagree, surface the conflict and stop the affected operation for resolution.

Fix a contradiction where the overbroad rule originates. A system instruction to save **every** deck conflicts with a refinement command that forbids saving. Adding emphasis to the command leaves both rules in force. Limit the system rule to new decks and make the validated-copy exception visible before tool selection. Leave the copy procedure with the refinement workflow.

Keep one owner for each rule, not necessarily one mention. A reminder before pushing that permission to commit isn't permission to publish protects a reader entering directly at delivery. A second copy of the delivery procedure just gives the two versions room to diverge.

## What earns its place?

Try removing a sentence, example or checklist. If the same reader can still choose the right action **and** avoid the wrong one, cut the repetition. Keep examples that distinguish plausible alternatives. Don't require a fixed number of alternatives when the evidence may support only one.

Put exceptions beside the action they limit and give a safe alternative when one exists. Use ordered steps where order matters. Link branch-specific detail directly from the choice that needs it, saying when to read it and why. If readers miss the link, check whether they can recognize its trigger before moving the whole reference into the main path.

Give the reader an observable stopping point. For a rename, finding the new file isn't enough: active consumers must resolve it and none should still depend on the old path. Don't turn that check into a narration or approval requirement unless the workflow calls for it.

## What did the check establish?

Replay the choice and its contrary case against the revised instructions. Separate what the evidence supports:

- **Source and structural checks** show what is written, parses, resolves or ships.
- **An assembled request capture** shows which instructions reached a particular request together, in which roles. A rendered index alone shows only that part of the context.
- **Observed behavior** requires an agent run. Inspect actions and outcomes, including whether the agent stopped. Scripted calls can test tools, not whether an agent would choose them.

Without a run, describe the expected decision or remaining risk, not a measured improvement.

Adapted selectively from Matt Pocock's [writing-for-agents](https://github.com/mattpocock/skills/tree/main/skills/productivity/writing-for-agents) guidance. Original skill-authoring provenance: [write-a-skill at the accepted historical baseline](https://github.com/mattpocock/skills/blob/d54c497aa94400a496d3f2c38be10fa5f284c5a9/skills/productivity/write-a-skill/SKILL.md). See [upstream license](UPSTREAM_LICENSE.md).
