---
name: pac-write-pi-prompts
description: "Author or update a Pi prompt file for this repo. Use when creating a new slash command or editing an existing prompt in prompts/."
license: MIT
compatibility: Pi coding agent
metadata:
  author: mypac
  stage: shared
---

# Writing Pi slash-command prompts

Use [pac-writing-for-agents](../pac-writing-for-agents/SKILL.md) for workflow wording. Pi derives the command name from the filename: `prompts/pac-lwot.md` exposes `/pac-lwot`. Keep the `pac-` prefix and update command references on rename.

## Does the command take arguments?

In mypac, give every template a specific, action-oriented `description` in YAML frontmatter. Pi can fall back to the first nonempty body line, but that line may not distinguish the command in completion.

**No arguments:** Omit both `argument-hint` and interpolation, as in `/pac-hello-world` and `/pac-caveman`.

**Accepts arguments, even optional ones:** Add an `argument-hint` such as `"[issue URL | free text]"`. Explain how to use the input in the instructions, then end the body with a single substitution:

```markdown
**Provided arguments**: $@
```

This placement is a mypac convention, not a Pi requirement. It keeps the template text before the input stable. That may help a provider reuse a matching request prefix, but earlier conversation can differ. Don’t infer cache hits, token savings or lower charges from placement alone.

## When line breaks matter

Pi parses arguments and joins them with spaces at `$@`. To keep a URL and a restriction on separate lines, quote them together as one argument:

```text
/pac-lwot "https://github.com/ladislas/mypac/issues/670
Do not push or open a PR."
```

Without the quotes, the newline becomes a space. Check the expansion for the restriction as well as the URL. Pi interprets quotes and escapes, so reference a file instead when you need the exact document text.
