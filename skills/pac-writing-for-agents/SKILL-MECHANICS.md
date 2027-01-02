# Pi skill mechanics

Use this reference for mypac skills. [Writing for agents](SKILL.md) covers how to review the decisions their instructions support.

## What Pi loads

The pinned `@earendil-works/pi-coding-agent` implementation distinguishes loading a skill from listing it for the model. When the pin changes, check the relevant code in `dist/core/`: `skills.js` for discovery and index formatting, `system-prompt.js` for index inclusion and `agent-session.js` for explicit invocation.

- **Directory discovery:** Pi looks for `SKILL.md` recursively and stops descending at a skill root. It also considers loose Markdown files directly in the search root when that root has no `SKILL.md`. Don't nest another skill under a skill.
- **Required for loading:** A declared `SKILL.md` needs parseable frontmatter with a nonblank string `description`. Pi skips the skill on failure. Without a nonempty string `name`, Pi uses the parent directory name. A different explicit name can load. When combining sources, the first skill of a given name wins; check collision diagnostics and the selected path.
- **Warnings, not rejection:** Pi warns above 1,024 characters for descriptions or 64 for names (JavaScript string length). Names should use lowercase ASCII letters, digits and single internal hyphens. Invalid name syntax also warns.
- **Visibility:** With a file reader available, Pi's standard system prompt lists visible skills by name, description and location, not body. YAML `disable-model-invocation: true` (boolean) omits a loaded skill from that index. It doesn't prevent explicit `/skill:name` expansion or reading the file. Hiding a skill is not access control.

## What mypac ships

mypac requires clean discovery without diagnostics. Put each repo-owned skill in `skills/pac-<name>/SKILL.md` and match `name` to the directory exactly. Keep the `pac-` prefix and the repository's license and metadata conventions even where Pi would accept less. For example:

```yaml
---
name: pac-link-check
description: "Check local Markdown links after moving a document. Skip external URLs."
license: MIT
metadata:
  author: mypac
  stage: shared
---
```

Add `compatibility` only for real environment requirements. Keep skill-specific references and helpers inside the skill directory. Put a repeatable, error-prone transformation in `scripts/` when its inputs and result can be checked reliably; leave judgment calls in the instructions.

Resolve relative references from the owning skill's directory and use absolute paths in Pi tool calls. For a visible skill, start at its current indexed location. For a workflow-only skill, preserve the explicit route through the validated `MYPAC_PACKAGE_ROOT`. If the required location is missing or ambiguous, stop that lookup rather than substituting a same-named file from history or the working directory. Project inputs still belong to the target project.

## Can the reader choose from the index?

Compare the description with neighboring entries using the words a requester would actually supply. Name the capability and the cue that distinguishes it. Sentence structure and grammatical person are editorial choices.

“Explain the architecture around this module” could match two entries about architecture. Compare the requested outcomes: mapping where the module fits points to `pac-zoom-out`; choosing an interface to deepen points to `pac-improve-architecture`. The word “architecture” alone doesn't request a refactoring proposal. If only the bodies make that distinction, revise the descriptions.

## Check the affected route

For a rename or move, follow consumers in `AGENTS.md`, docs, prompts, sibling skills, manifests and tests. Resolve links from the installed location, including support files, not just from the checkout.

Choose checks from the repository root according to what changed:

- **Discovery or visibility:** `node --experimental-strip-types --test scripts/workflow-routing.test.mjs` checks the intended visible/workflow-only split. Update the classification for new or renamed skills.
- **Packaging or paths:** `node --experimental-strip-types --test scripts/package-consumer.test.mjs` exercises a clean install. Check any changed reference the suite doesn't cover.
- **Skills in `chatgpt-skills.json`:** also verify the portable export. References must stay inside the exported skill.
