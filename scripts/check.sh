#!/usr/bin/env bash
# Run every check this repository has. Run it before you push.
#
# Usage: scripts/check.sh [base]
#
# The version checks compare your tree with [base], which is origin/main unless
# you name another branch or commit.
#
# `.github/workflows/guards.yml` calls this script, so each check is written
# here and nowhere else. GitHub Actions does not start jobs on this account, so
# a person running this script is what runs the checks.
#
# The script stops at the first check that fails, once that check has named
# every problem it found. It exits 0 when every check passes, 1 when a check
# fails, and 2 when the checks could not run.
#
# It reads the files as they are in your tree, committed or not. It changes no
# file, and installs nothing. The one thing it asks the network for is [base].
#
# Needs git and Node.js. Keep it bash 3.2 compatible (macOS /bin/bash).

set -uo pipefail
unset CDPATH

manifest=".claude-plugin/plugin.json"

note() {
    echo "note: $*" >&2
}

# For a check that could not run, which is not the same as one that failed.
stop() {
    echo "check: $*" >&2
    exit 2
}

# Runs one check and prints its title. A check's own output is only worth
# reading when it fails, so that is the only time it is shown.
check() {
    local title="$1" output
    shift
    if output="$("$@" 2>&1)"; then
        echo "ok      $title"
        return 0
    fi
    echo "FAILED  $title" >&2
    printf '%s\n' "$output" >&2
    exit 1
}

# Lists the files in the tree that match the given patterns, each ending in a
# NUL. It includes new files you have not added yet, and leaves out ignored
# ones. Asking git is what keeps a new folder from being missed: a list of
# folders written here would have to be kept up by hand.
files() {
    git ls-files -z --cached --others --exclude-standard -- "$@"
}

# Every check below that reads a list of files fails when the list is empty.
# This repository has files of each kind, so an empty list means the check has
# stopped looking in the right place.

shell_scripts_parse() {
    local shell=bash first file found=0 bad=0
    local shebang='^#!.*[/ ](ba)?sh([^a-z]|$)'
    # macOS keeps bash 3.2 here, whatever newer bash comes first on PATH, and
    # some syntax that a newer bash accepts does not parse in 3.2.
    if [ -x /bin/bash ]; then
        shell=/bin/bash
    fi
    while IFS= read -r -d '' file; do
        [ -f "$file" ] || continue
        first=""
        IFS= read -r first <"$file"
        # hooks/run-hook.cmd is a batch file and a shell script in one, and it
        # opens with this line in place of a `#!` line.
        if ! [[ "$first" =~ $shebang ]] && [ "$first" != ": << 'CMDBLOCK'" ]; then
            continue
        fi
        found=1
        "$shell" -n "$file" || bad=1
    done < <(files)
    if [ "$found" = 0 ]; then
        echo "found no shell script to parse"
        return 1
    fi
    return "$bad"
}

node_scripts_parse() {
    local file found=0 bad=0
    while IFS= read -r -d '' file; do
        [ -f "$file" ] || continue
        found=1
        node --check "$file" </dev/null || bad=1
    done < <(files '*.mjs')
    if [ "$found" = 0 ]; then
        echo "found no Node script to parse"
        return 1
    fi
    return "$bad"
}

tests_pass() {
    local file
    set --
    while IFS= read -r -d '' file; do
        [ -f "$file" ] && set -- "$@" "$file"
    done < <(files '*.test.mjs')
    if [ "$#" = 0 ]; then
        echo "found no test file to run"
        return 1
    fi
    # The spec reporter lists the failed tests again at the end.
    node --test --test-reporter=spec "$@" </dev/null
}

# Prints the version in the manifest on standard input. $1 says whose it is.
version_in() {
    node -e '
        let version;
        try {
            version = JSON.parse(require("node:fs").readFileSync(0, "utf8")).version;
        } catch {}
        if (!/^\d+\.\d+\.\d+$/.test(String(version))) {
            console.error(`the plugin.json in ${process.argv[1]} has no major.minor.patch version`);
            process.exit(1);
        }
        console.log(version);
    ' "$1"
}

# Sets `theirs`, the version on the base, and `merged`, the version the base
# would have once this tree merges into it.
#
# `merged` is not always the version in this tree. A branch that never touched
# the version takes the version on the base when it merges, so a branch that is
# only behind has not lowered anything.
read_versions() {
    local ours forked
    ours="$(version_in "this tree" <"$manifest")" || return 1
    theirs="$(git show "$base_commit:$manifest" | version_in "$base")" || return 1
    forked="$(git show "$fork:$manifest" | version_in "$fork")" || return 1
    merged="$ours"
    if [ "$ours" = "$forked" ]; then
        merged="$theirs"
    fi
}

# True when version $1 is older than version $2.
older() {
    local a1 a2 a3 b1 b2 b3
    IFS=. read -r a1 a2 a3 <<<"$1"
    IFS=. read -r b1 b2 b3 <<<"$2"
    if [ "$a1" -ne "$b1" ]; then
        [ "$a1" -lt "$b1" ]
    elif [ "$a2" -ne "$b2" ]; then
        [ "$a2" -lt "$b2" ]
    else
        [ "$a3" -lt "$b3" ]
    fi
}

# scripts/check-manifests.sh compares the manifests in this tree with each
# other, so two branches that bump from the same release both pass it. The
# second one to merge could still put an older version on the base.
version_is_not_older() {
    local theirs merged
    read_versions || return 1
    if older "$merged" "$theirs"; then
        echo "This branch sets the version to $merged, and $base is already at $theirs."
        echo "Merge $base into this branch, then raise the version past $theirs."
        return 1
    fi
}

# True when an install uses the file, so a change to it needs a new version.
#
# An install holds a copy of the whole repository. This names the files in that
# copy that no command, skill, agent or hook reads, and counts every other
# file. A new kind of file is therefore counted until someone lists it here.
is_shipped() {
    case "$1" in
        # Written for people who read or work on this repository.
        README.md | CHANGELOG.md | CONTRIBUTING.md | AGENTS.md | CLAUDE.md | LICENSE) return 1 ;;
        .github/* | .gitignore) return 1 ;;
        # Tests, and the scripts only a maintainer runs.
        *.test.mjs) return 1 ;;
        scripts/check.sh | scripts/check-commands.mjs | scripts/check-manifests.sh) return 1 ;;
        scripts/sync-cursor-plugin.sh) return 1 ;;
        # Claude Code reads this from its copy of the marketplace, which it
        # updates whether or not the plugin's version moves.
        .claude-plugin/marketplace.json) return 1 ;;
    esac
    return 0
}

# Lists the shipped files that merging this tree would change on the base.
shipped_changes() {
    local file
    while IFS= read -r -d '' file; do
        is_shipped "$file" || continue
        # The base can already hold this exact change, as it does after a pull
        # request from this branch is squash-merged.
        git --literal-pathspecs diff --quiet "$base_commit" -- "$file" && continue
        echo "  $file"
    done < <(git diff -z --name-only --no-renames "$fork")
    # A file nobody has added yet counts only inside a folder the plugin
    # already has. Anywhere else it is more likely an editor's folder or a
    # scratch file, and it counts once it is added.
    while IFS= read -r -d '' file; do
        is_shipped "$file" || continue
        case "$file" in
            */*) git cat-file -e "$base_commit:${file%%/*}" 2>/dev/null || continue ;;
            *) continue ;;
        esac
        echo "  $file (not added to git)"
    done < <(git ls-files -z --others --exclude-standard)
}

# A shipped file that changes without a new version FAILS. It does not warn.
#
# Merging to main is this plugin's release: there is no later step that would
# catch a missed bump. Claude Code updates an install only when the version
# moves, so the change never reaches anyone who already has that version, while
# a new install of the same version does get it. Pull requests #10 and #11
# merged that way, and no 1.7.0 install received either one until 1.7.1.
#
# A warning would print beside a passing result, and the push would go ahead.
# Failing costs one patch number. If a file here truly reaches no install, add
# it to is_shipped above.
shipped_changes_have_a_new_version() {
    local theirs merged changes
    changes="$(shipped_changes)"
    [ -n "$changes" ] || return 0
    read_versions || return 1
    [ "$merged" = "$theirs" ] || return 0
    echo "These shipped files change, but $base would stay at version $theirs:"
    printf '%s\n' "$changes"
    echo "Claude Code updates an install only when the version moves, so an install on $theirs would never receive them."
    echo "Raise \"version\" past $theirs in $manifest and .codex-plugin/plugin.json, and add a CHANGELOG.md entry."
    return 1
}

# Updates this clone's copy of the branch $2 on the remote $1. Git can wait
# minutes on a network that never answers, and macOS has no timeout(1), so Node
# holds the clock. GIT_TERMINAL_PROMPT=0 makes git fail where it would stop and
# ask for a password.
fetch() {
    GIT_TERMINAL_PROMPT=0 node -e '
        const { spawnSync } = require("node:child_process");
        const { status } = spawnSync("git", process.argv.slice(1), { stdio: "ignore", timeout: 20_000 });
        process.exit(status === 0 ? 0 : 1);
    ' fetch --quiet --no-tags "$1" "+refs/heads/$2:refs/remotes/$1/$2"
}

case "${1:-}" in
    -*)
        echo "usage: scripts/check.sh [base]" >&2
        exit 2
        ;;
esac
if [ "$#" -gt 1 ]; then
    echo "usage: scripts/check.sh [base]" >&2
    exit 2
fi

cd -P "$(dirname "$0")/.." || exit 2
for tool in git node; do
    command -v "$tool" >/dev/null 2>&1 || stop "$tool is not on PATH, so no check ran."
done
if ! prefix="$(git rev-parse --show-prefix)" || [ -n "$prefix" ]; then
    stop "$PWD is not the top of a git clone, so no check ran."
fi

check "The manifests and the marketplace entry agree" scripts/check-manifests.sh
check "Every shell script parses" shell_scripts_parse
check "Every Node script parses" node_scripts_parse
check "Every command's front matter parses and names a description" node scripts/check-commands.mjs commands

base="${1:-origin/main}"
remote="${base%%/*}"
if [ "$remote" != "$base" ] && git config --get "remote.$remote.url" >/dev/null; then
    fetch "$remote" "${base#*/}" ||
        note "could not fetch $base, so the version checks use this clone's last copy of it."
fi
fork=""
if base_commit="$(git rev-parse --verify --quiet "$base^{commit}")"; then
    fork="$(git merge-base "$base_commit" HEAD)" || fork=""
fi

compared=1
if [ -n "$fork" ]; then
    check "The version is not older than the one on $base" version_is_not_older
    check "Changed shipped files come with a new version" shipped_changes_have_a_new_version
elif [ -n "${1:-}" ]; then
    stop "this clone has no commit that $base and HEAD share, so the version checks did not run. Fetch $base, or name another base."
else
    # Nobody named a base, and a clone that has never held origin/main may have
    # no network to get it from. That is no fault in the change.
    compared=0
fi

check "The tests pass" tests_pass

if [ -n "$(git status --porcelain)" ]; then
    note "some of what was checked is not committed yet. Commit it before you push."
fi
if [ "$compared" = 0 ]; then
    note "THE VERSION CHECKS DID NOT RUN, because this clone has no commit that $base and HEAD share."
    note "Run \`git fetch origin main\`, or \`git fetch --unshallow\` in a shallow clone, then run this again."
    echo "Every other check passed."
    exit 0
fi
echo "Every check passed."
