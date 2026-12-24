#!/usr/bin/env node
// Tests for scripts/check.sh. Each one builds a small plugin in a git clone
// with an `origin` of its own, breaks one thing, and runs the real script.
//
// The small plugin has its own one-line test file and not this one, so the
// script's test step does not start these tests again.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const POSIX_ONLY = { skip: process.platform === "win32" ? "scripts/check.sh is a bash script" : false };

// Built from nothing rather than copied from process.env. A git hook sets
// GIT_DIR, which would point every git command here at the real repository, and
// `node --test` sets NODE_TEST_CONTEXT, which makes a `node --test` inside it
// run no test and exit 0.
const ENV = {
  PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
  HOME: tmpdir(),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

/** A clone of a small plugin at version 1.0.0, on `main`, level with `origin/main`. */
function plugin(t) {
  // The space is deliberate: a check that mishandles one can pass without
  // reading anything.
  const top = mkdtempSync(join(tmpdir(), "oxagen check "));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const root = join(top, "clone");
  mkdirSync(root);

  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, env: ENV, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const setVersion = (version) => {
    const shared = {
      name: "oxagen",
      version,
      homepage: "https://example.com",
      repository: "https://example.com/plugin",
      license: "MIT",
      keywords: ["oxagen"],
    };
    write(".claude-plugin/plugin.json", JSON.stringify(shared));
    write(
      ".codex-plugin/plugin.json",
      JSON.stringify({ ...shared, skills: "./skills/", hooks: "./hooks/codex-hooks.json" }),
    );
  };
  const commit = (message = "change") => {
    git("add", "--all");
    git("commit", "--quiet", "--message", message);
  };
  const check = (...args) => {
    const result = spawnSync(join(root, "scripts/check.sh"), args, {
      cwd: top,
      env: ENV,
      encoding: "utf8",
      timeout: 60_000,
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };

  setVersion("1.0.0");
  const { name, homepage, repository, license } = JSON.parse(
    readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8"),
  );
  write(
    ".claude-plugin/marketplace.json",
    JSON.stringify({ name, plugins: [{ name, homepage, repository, license }] }),
  );
  write("README.md", "# A small plugin\n");
  write("commands/hello.md", '---\ndescription: "Says hello."\n---\n\nSay hello.\n');
  write("skills/hello/SKILL.md", "Say hello.\n");
  write("hooks/codex-hooks.json", "{}\n");
  write("hooks/session-start", "#!/usr/bin/env bash\necho hello\n");
  write("hooks/run-hook.cmd", ": << 'CMDBLOCK'\n@echo off\nCMDBLOCK\necho hello\n");
  write("hooks/register.mjs", "export const hello = 1;\n");
  write("scripts/hello.test.mjs", 'import test from "node:test";\ntest("hello", () => {});\n');
  for (const script of ["check.sh", "check-manifests.sh", "check-commands.mjs"]) {
    copyFileSync(join(SCRIPTS, script), join(root, "scripts", script));
    chmodSync(join(root, "scripts", script), 0o755);
  }

  git("init", "--quiet");
  git("symbolic-ref", "HEAD", "refs/heads/main");
  commit("first");
  const origin = join(top, "origin.git");
  git("clone", "--quiet", "--bare", root, origin);
  git("remote", "add", "origin", origin);
  git("fetch", "--quiet", "origin");

  return { origin, git, write, setVersion, commit, check, remove: (path) => rmSync(join(root, path)) };
}

test("passes on main", POSIX_ONLY, (t) => {
  const { status, output } = plugin(t).check();
  assert.equal(status, 0, output);
  assert.match(output, /Every check passed\.\n$/);
  assert.doesNotMatch(output, /note:/);
});

// One row for each way to break a check: the title that must be marked as
// failed, a line its output must hold, and the break itself.
const BREAKS = [
  [
    "one manifest's version moves without the other's",
    "The manifests and the marketplace entry agree",
    /version differs/,
    (p) => p.write(".claude-plugin/plugin.json", JSON.stringify({ name: "oxagen", version: "1.0.1" })),
  ],
  [
    "a hook does not parse",
    "Every shell script parses",
    /hooks\/session-start/,
    (p) => p.write("hooks/session-start", "#!/usr/bin/env bash\nif true; then\n"),
  ],
  [
    "the hook launcher, which has no #! line, does not parse",
    "Every shell script parses",
    /hooks\/run-hook\.cmd/,
    (p) => p.write("hooks/run-hook.cmd", ": << 'CMDBLOCK'\n@echo off\nCMDBLOCK\nif true; then\n"),
  ],
  [
    "a shell script in a new folder does not parse",
    "Every shell script parses",
    /skills\/hello\/run/,
    (p) => p.write("skills/hello/run", "#!/bin/sh\nif true; then\n"),
  ],
  [
    "a Node script does not parse",
    "Every Node script parses",
    /hooks\/register\.mjs/,
    (p) => p.write("hooks/register.mjs", "export const = 1;\n"),
  ],
  [
    "a command has no front matter",
    "Every command's front matter parses and names a description",
    /hello\.md: no front matter/,
    (p) => p.write("commands/hello.md", "Say hello.\n"),
  ],
  [
    "a test under hooks/ fails",
    "The tests pass",
    /broken on purpose/,
    (p) =>
      p.write(
        "hooks/register.test.mjs",
        'import test from "node:test";\ntest("broken on purpose", () => { throw new Error("no"); });\n',
      ),
  ],
  ["there is no test to run", "The tests pass", /found no test file/, (p) => p.remove("scripts/hello.test.mjs")],
  [
    "the version goes down",
    "The version is not older than the one on origin/main",
    /sets the version to 0\.9\.0, and origin\/main is already at 1\.0\.0/,
    (p) => p.setVersion("0.9.0"),
  ],
  [
    "the version is not three numbers",
    "The version is not older than the one on origin/main",
    /this tree has no major\.minor\.patch version/,
    (p) => p.setVersion("1.1"),
  ],
  [
    "a shipped file changes and the version does not",
    "Changed shipped files come with a new version",
    /would stay at version 1\.0\.0:\n {2}skills\/hello\/SKILL\.md\n/,
    (p) => p.write("skills/hello/SKILL.md", "Say hello twice.\n"),
  ],
];

for (const [name, title, line, breakIt] of BREAKS) {
  test(`fails when ${name}`, POSIX_ONLY, (t) => {
    const p = plugin(t);
    breakIt(p);
    const { status, output } = p.check();
    assert.equal(status, 1, output);
    assert.ok(output.includes(`FAILED  ${title}\n`), output);
    assert.match(output, line);
    assert.doesNotMatch(output, /Every check passed/);
  });
}

test("names every script that does not parse, not only the first", POSIX_ONLY, (t) => {
  const p = plugin(t);
  p.write("hooks/session-start", "#!/usr/bin/env bash\nif true; then\n");
  p.write("scripts/second.sh", "#!/usr/bin/env bash\nif true; then\n");
  const { output } = p.check();
  assert.match(output, /hooks\/session-start/);
  assert.match(output, /scripts\/second\.sh/);
});

test("a shipped change passes once the version moves", POSIX_ONLY, (t) => {
  const p = plugin(t);
  p.write("skills/hello/SKILL.md", "Say hello twice.\n");
  p.setVersion("1.0.1");
  p.commit();
  const { status, output } = p.check();
  assert.equal(status, 0, output);
});

test("a removed or renamed shipped file counts as a change", POSIX_ONLY, (t) => {
  const p = plugin(t);
  p.git("mv", "commands/hello.md", "commands/greet.md");
  p.commit();
  const { status, output } = p.check();
  assert.equal(status, 1, output);
  assert.match(output, / {2}commands\/greet\.md\n {2}commands\/hello\.md\n/);
});

test("a new file counts before it is added, but only in a folder the plugin has", POSIX_ONLY, (t) => {
  const p = plugin(t);
  p.write("scratch.txt", "mine\n");
  p.write(".editor/settings.json", "{}\n");
  assert.equal(p.check().status, 0);
  p.write("skills/new/SKILL.md", "New.\n");
  const { status, output } = p.check();
  assert.equal(status, 1, output);
  assert.match(output, /skills\/new\/SKILL\.md \(not added to git\)/);
  assert.doesNotMatch(output, /scratch|editor/);
});

test("files that no install reads need no new version", POSIX_ONLY, (t) => {
  const p = plugin(t);
  p.write("README.md", "# Another name\n");
  p.write(".github/workflows/guards.yml", "name: guards\n");
  p.write("scripts/hello.test.mjs", 'import test from "node:test";\ntest("goodbye", () => {});\n');
  p.commit();
  const { status, output } = p.check();
  assert.equal(status, 0, output);
});

/** Moves `main` on the origin past the branch the clone is on. */
function mergeOnOrigin(p, change) {
  const branch = p.git("symbolic-ref", "--short", "HEAD");
  p.git("checkout", "--quiet", "-B", "elsewhere", "origin/main");
  change();
  p.commit("merged by someone else");
  p.git("push", "--quiet", "origin", "elsewhere:main");
  // Back to what this clone knew before that push, so the script has to fetch.
  p.git("update-ref", "refs/remotes/origin/main", "elsewhere~1");
  p.git("checkout", "--quiet", branch);
}

test("two branches that take the same new version: the second fails", POSIX_ONLY, (t) => {
  const p = plugin(t);
  p.git("checkout", "--quiet", "-b", "second");
  p.write("skills/hello/SKILL.md", "Say hello twice.\n");
  p.setVersion("1.0.1");
  p.commit();
  mergeOnOrigin(p, () => {
    p.write("hooks/session-start", "#!/usr/bin/env bash\necho hi\n");
    p.setVersion("1.0.1");
  });
  const { status, output } = p.check();
  assert.equal(status, 1, output);
  assert.match(output, /would stay at version 1\.0\.1:\n {2}skills\/hello\/SKILL\.md\n/);
  assert.doesNotMatch(output, /session-start/, "main's own change is not this branch's");
});

test("a branch that is only behind main passes", POSIX_ONLY, (t) => {
  const p = plugin(t);
  p.git("checkout", "--quiet", "-b", "docs");
  p.write("README.md", "# Another name\n");
  p.commit();
  mergeOnOrigin(p, () => p.setVersion("1.1.0"));
  const { status, output } = p.check();
  assert.equal(status, 0, output);
});

test("a branch that was already squash-merged passes", POSIX_ONLY, (t) => {
  const p = plugin(t);
  const change = () => {
    p.write("skills/hello/SKILL.md", "Say hello twice.\n");
    p.setVersion("1.0.1");
  };
  p.git("checkout", "--quiet", "-b", "merged");
  change();
  p.commit();
  mergeOnOrigin(p, change);
  const { status, output } = p.check();
  assert.equal(status, 0, output);
});

test("with no network, compares with the last copy of origin/main", POSIX_ONLY, (t) => {
  const p = plugin(t);
  rmSync(p.origin, { recursive: true });
  const passing = p.check();
  assert.equal(passing.status, 0, passing.output);
  assert.match(passing.output, /could not fetch origin\/main/);
  p.write("skills/hello/SKILL.md", "Say hello twice.\n");
  const failing = p.check();
  assert.equal(failing.status, 1, failing.output);
  assert.match(failing.output, /FAILED {2}Changed shipped files come with a new version/);
});

test("with no copy of origin/main at all, says the version checks did not run", POSIX_ONLY, (t) => {
  const p = plugin(t);
  rmSync(p.origin, { recursive: true });
  p.git("update-ref", "-d", "refs/remotes/origin/main");
  const { status, output } = p.check();
  assert.equal(status, 0, output);
  assert.match(output, /THE VERSION CHECKS DID NOT RUN/);
  assert.doesNotMatch(output, /Every check passed/);
});

test("a base named on the command line has to exist", POSIX_ONLY, (t) => {
  const { status, output } = plugin(t).check("origin/no-such-branch");
  assert.equal(status, 2, output);
  assert.match(output, /the version checks did not run/);
});
