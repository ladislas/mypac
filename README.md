# mypac

**mypac** stands for **My Personal AI Config**. It is an opinionated package of reusable [Pi](https://github.com/badlogic/pi-mono/tree/main/packages/pi-coding-agent) assets for coding workflows.

Use it as a personal lab, install it as a Pi package, or browse it for extensions, prompts, skills, personas, and themes worth adapting to your own setup.

## What you get

- **Extensions** add commands, tools, UI flows, and workflow guardrails.
- **Skills** encode repeatable repository and GitHub workflows.
- **Prompts** expose common work modes as slash commands.
- **Personas and themes** customize communication and presentation.

See the complete [asset catalog](docs/catalog.md).

## Quick start

### 1. Clone and set up the environment

Install [`mise`](https://mise.jdx.dev/) and [Pi](https://github.com/earendil-works/pi) first. Configure persistent [mise activation](https://mise.jdx.dev/cli/activate.html) or [shims](https://mise.jdx.dev/dev-tools/shims.html), then run:

```sh
git clone https://github.com/ladislas/mypac.git
cd mypac
./scripts/install.sh
```

**After each pull, run `./scripts/install.sh` again from the checkout.** It runs `mise run bootstrap` with task auto-install disabled so bootstrap controls installation order. It rebuilds local Node dependencies, installs repository tools, reconciles [global tools and Pi packages](.mise/global-environment), registers mypac, refreshes hooks and browser setup, and verifies the result.

For narrower repairs, `mise run deps` only rebuilds checkout dependencies (`npm ci`); `mise run --skip-tools sync` runs global reconciliation, setup and verification but skips checkout dependencies and repository tool installation. Neither replaces bootstrap after a pull.

Restart Pi from a fresh shell if tools changed. See [setup troubleshooting](docs/development.md#after-a-pull) for PATH and Headroom checks.

### 2. Try a workflow

```text
/pac-hello-world
```

Plain one-line requests work unquoted. To preserve newlines, indentation, and repeated spaces, wrap the entire argument (target and instructions) in straight double quotes. Escape any double quote inside it as `\"`.

Investigate without making changes:

```text
/pac-llat "The footer shows \"12 items\" after I filter the list to 3.

Please check:
  - Where does the footer get its count?
  - Which count does the list use?

Explain the mismatch without editing files."
```

Implement a fix (replace the URL with your issue link):

```text
/pac-lwot "https://github.com/owner/repo/issues/123

Update the footer to show the filtered count.
Add regression tests for:
  - A filter that matches some items
  - A filter that matches no items"
```

To launch Pi inside this repository, run:

```sh
mise run pi
```

## Common workflows

| Command | Purpose |
| --- | --- |
| `/pac-llat` | Investigate, explore, or plan without implementing |
| `/pac-lwot` | Execute work from an issue, PRD, URL, or conversation |
| `/pac-grill-with-docs` | Refine issue-backed work and preserve decisions |
| `/pac-to-prd` | Turn context into a product requirements document |
| `/pac-to-issues` | Split an agreed plan into implementation issues |

Ask Pi to review code or create a GitHub issue in plain language. The [asset catalog](docs/catalog.md) lists available commands and skills.

## Documentation

- [Asset catalog](docs/catalog.md) — extensions, skills, prompts, personas, and themes
- [Development guide](docs/development.md) — repository setup, tooling, hooks, and maintenance
- [Integrations](docs/integrations.md) — optional tools such as Headroom
- [Changelog](CHANGELOG.md) — notable repository changes

## Repository layout

```text
extensions/  Pi extensions and tools
prompts/     Slash-command prompt templates
skills/      Reusable workflow instructions
personas/    Runtime persona prompt content
themes/      Pi themes
```

## Status

This is a living repository. Prefer evergreen principles, repeatable experiments, and dated decisions over static vendor snapshots.

## Inspiration and attribution

Ideas are happily stolen, reviewed, modified, and improved from:

- [mitsuhiko/agent-stuff](https://github.com/mitsuhiko/agent-stuff)
- [mattpocock/skills](https://github.com/mattpocock/skills)
- the broader Pi ecosystem

## License

Released under the [MIT License](LICENSE).
