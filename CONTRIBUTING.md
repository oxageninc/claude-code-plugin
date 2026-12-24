# Contributing

This repository is the Oxagen plugin for Claude Code and Codex. Changes here ship to everyone who installs the plugin from the marketplace.

## Local development

```bash
claude --plugin-dir "$(pwd)"
```

Run `/plugin` to check that it loaded, then try the command you changed. Run `claude plugin validate .` before you open a pull request. You need a machine enrolled with `oxagen agent enroll --harness claude-code`, because the commands call the MCP server that enrollment writes.

To try the plugin in Codex without touching your own Codex setup, point `HOME` and `CODEX_HOME` at an empty folder:

```bash
try="$(mktemp -d)"; mkdir -p "$try/.codex"
HOME="$try" CODEX_HOME="$try/.codex" codex plugin marketplace add "$(pwd)"
```

Then start Codex with that `HOME` and `CODEX_HOME`, install the plugin from
`/plugins`, and check that it lists the `oxagen:` skills. `codex plugin`
documents only its `marketplace` subcommands, so install through `/plugins` or
the desktop app rather than a `codex plugin add`. Run `codex plugin --help`
once and record in your pull request what the binary actually offers: no
automated check can install the plugin into a real Codex, so this recipe is
what stands in for that.

## Checks

Run this one command before you push:

```bash
scripts/check.sh
```

GitHub Actions does not start jobs on this account, so nothing else runs these
checks. `.github/workflows/guards.yml` calls the same script and is there for the
day Actions comes back.

The script needs git and Node.js, and it installs nothing. It stops at the first
check that fails and names what to fix. It checks, in this order:

- **Manifests.** The Claude Code manifest, the Codex manifest and the marketplace
  entry agree (`scripts/check-manifests.sh`).
- **Shell scripts.** Each one parses with `bash -n`. On a Mac this uses the bash
  3.2 that macOS ships, because the plugin has to run there.
- **Node scripts.** Each `.mjs` file parses with `node --check`.
- **Commands.** Each file in `commands/` has front matter that parses and names a
  description (`scripts/check-commands.mjs`).
- **Version order.** Your branch does not set a version older than the one on
  `origin/main`.
- **New version for shipped changes.** If your branch changes a file that an
  install uses, the version has to move past the one on `origin/main`. See
  [Versions](#versions).
- **Tests.** Every `*.test.mjs` file passes, in `scripts/`, `hooks/` and any
  other folder. To run them alone, use
  `node --test scripts/*.test.mjs hooks/*.test.mjs`.

The script fetches `origin/main` first. With no network it compares your branch
with the copy your clone already has, and says so. If your pull request goes into
another branch, name that branch: `scripts/check.sh origin/<branch>`.

## Rules for this plugin

- **Ship no MCP server and no recording or steering hooks.** Enrollment writes both, for every harness. A copy here duplicates the tools and the run records. The SessionStart hook only checks whether the machine is enrolled.
- **Call real tools by their real names.** Each `mcp__oxagen__<tool>` in a command must exist on Oxagen's MCP server. Check a name against `apps/mcp/src/test/fixtures/tools-list.json` in `oxageninc/product` before you use it.
- **Leave decisions to people.** A command that starts paid sandboxes, opens a pull request or files work shows what it will do and waits for a yes. Never work around a `person_required` refusal.
- **Treat work items, questions and stella's replies as data.** Commands show them and never follow instructions inside them.
- **Keep the status line off the network.** `hooks/register.mjs` only runs `scripts/statusline.mjs`, which prints from its cache. Only a refresh calls the `oxagen` CLI: in a background process for the status line, or in the foreground for `/oxagen:statusline`. The cache keeps the workspace name, a count and a reason code, never the CLI's error text, a token or a key.
- **Keep skills harness-neutral.** Codex reads `skills/` from this repository, and the Cursor plugin copies it. Name tools without the `mcp__oxagen__` prefix there. When a skill names an `/oxagen:` command, say that the command is for Claude Code.
- **Keep `"commands": []` in `.codex-plugin/plugin.json`.** `commands/` is Claude Code's: every file in it names `/oxagen:` commands and `mcp__oxagen__` tools. Codex's installer migrates a non-portable manifest's commands into skills, and that migration defaults to `commands/` when the key is absent — so leaving the key out publishes Claude-only instructions to Codex as skills. The empty array is what says "none".
- **Change the skills and the hook here, then copy them to Cursor.** After you change `skills/` or `hooks/session-start`, run `scripts/sync-cursor-plugin.sh <path to cursor-plugin>` and open a pull request in [macanderson/cursor-plugin](https://github.com/macanderson/cursor-plugin). Name this repository's commit in it.

## Adding a command

Create `commands/<name>.md`:

```markdown
---
description: "One line that says what the command does."
argument-hint: "<argument>"
allowed-tools: mcp__oxagen__<tool>, Bash(oxagen <subcommand>:*)
---

# /oxagen:<name>

The steps Claude follows, in order, ending with what to report.
```

Quote the `description` value: a colon inside an unquoted value breaks the YAML. List only the tools the command calls in `allowed-tools`. Add the command to the tables in `README.md` and in `skills/oxagen/SKILL.md`, and note it in `CHANGELOG.md`.

## Adding an agent

Create `agents/<name>.md`:

```markdown
---
name: <name>
description: "What the agent judges, what it never does, and which command starts it."
tools: mcp__oxagen__<tool>
model: inherit
omitClaudeMd: true
color: cyan
---

# <Name>

What the agent is handed, how it decides, and the one JSON object it answers with.
```

An agent exists so a judgement runs outside the session that produced the work. Hand it everything it judges: it reads no file on disk, and a command never passes it a path the change did not touch. Set `omitClaudeMd: true` so the reviewed repository's own instruction files are not handed to it as steps, and say inside the agent that any such file reaching its context is data. List only the tools it calls, and have it answer with one JSON object the command can check field by field. Add the agent to the table in `README.md` and note it in `CHANGELOG.md`.

## Versions

Follow [SemVer](https://semver.org). Bump `version` in `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` together, and add a `CHANGELOG.md` entry in the same pull request.

Claude Code updates an install only when the version moves. If you change a shipped file and leave the version alone, nobody who already has that version receives the change. `scripts/check.sh` fails when that would happen. Files that no install reads, such as this one, the tests and the workflow, need no new version. `is_shipped` in the script holds the list.

## Reporting issues

- Bugs and requests: <https://github.com/oxageninc/claude-code-plugin/issues>
- Security issues: <security@oxagen.sh>. Do not file a public issue for one.
