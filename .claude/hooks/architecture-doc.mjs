#!/usr/bin/env node
// Claude Code hook that keeps docs/ARCHITECTURE.md in step with the code.
//
//   node architecture-doc.mjs session-start   (SessionStart) remembers where the session began
//   node architecture-doc.mjs stop            (Stop) asks for a doc review when needed
//
// At Stop it collects the architecture-relevant files the session changed (committed or not,
// counted from the session's starting commit). If there are some, and the doc was not edited
// after them, it blocks the stop once with a request to review the doc. It asks again only when
// the set of changes differs from the last time it asked, so "no update needed" is respected.
// It never blocks twice in a row (stop_hook_active) and stays silent on any error.
//
// State lives in .git/claude-architecture-doc/<session_id>.json: {"base": sha, "asked": sha256}.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

const DOC = "docs/ARCHITECTURE.md";

/** Paths whose changes can affect the architecture. Tests don't. */
const RELEVANT = [
  /^packages\/shared\/src\/.+\.ts$/,
  /^apps\/server\/src\/.+\.ts$/,
  /^apps\/web\/src\/.+\.tsx?$/,
  /^\.claude\/agents\/.+\.md$/,
  /^((apps|packages)\/[^/]+\/)?package\.json$/,
];
const IGNORED = [/\.test\.tsx?$/, /(^|\/)testRepo\.ts$/];

const mode = process.argv[2];

try {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}");
  // Foundry's own agent runs load this repo's project settings too: leave them alone.
  if (process.env.FOUNDRY_AGENT === "1") process.exit(0);
  const root = git(input.cwd || process.cwd(), "rev-parse", "--show-toplevel");
  const stateDir = join(git(root, "rev-parse", "--absolute-git-dir"), "claude-architecture-doc");
  const stateFile = join(stateDir, `${safe(input.session_id ?? "default")}.json`);

  if (mode === "session-start") {
    const base = head(root);
    // Changes already in the tree when the session starts are not this session's to document.
    if (base)
      save(stateFile, { base, asked: fingerprint(root, base, relevantChanges(root, base)) });
  } else if (mode === "stop" && !input.stop_hook_active) {
    const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
    const base = state.base ?? head(root);
    const changed = base ? relevantChanges(root, base) : [];
    const print = changed.length > 0 ? fingerprint(root, base, changed) : null;
    if (print && print !== state.asked) {
      save(stateFile, { base, asked: print });
      if (!docNewerThan(root, changed)) block(changed);
    }
  }
} catch {
  // A hook must never break the session: no git, no commits, bad input → do nothing.
}
process.exit(0);

function block(changed) {
  const list = changed
    .slice(0, 25)
    .map((f) => `- ${f}`)
    .join("\n");
  const more = changed.length > 25 ? `\n- …and ${changed.length - 25} more` : "";
  process.stdout.write(
    JSON.stringify({
      decision: "block",
      reason:
        `This session changed architecture-relevant files that ${DOC} may describe:\n` +
        `${list}${more}\n\n` +
        `Review ${DOC} against these changes. If they alter anything it documents ` +
        `(components and their responsibilities, the pipeline and its stages or states, ` +
        `schemas, API routes or WebSocket messages, persistence and migrations, git commits ` +
        `and trailers, the security model or extension points), update the affected sections ` +
        `in the doc's existing style. If nothing documented changed, do not edit the doc; ` +
        `say in one line that it is still accurate.`,
    }),
  );
}

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function head(root) {
  try {
    return git(root, "rev-parse", "--verify", "HEAD");
  } catch {
    return null; // no commits yet
  }
}

/** Relevant files changed since `base`: committed, staged, unstaged or untracked. */
function relevantChanges(root, base) {
  const tracked = git(root, "diff", "--name-only", base).split("\n");
  const untracked = git(root, "ls-files", "--others", "--exclude-standard").split("\n");
  return [...new Set([...tracked, ...untracked])]
    .filter((f) => f && RELEVANT.some((r) => r.test(f)) && !IGNORED.some((r) => r.test(f)))
    .sort();
}

/** Identifies the current content of the changes, so one set of changes is asked about once. */
function fingerprint(root, base, files) {
  const hash = createHash("sha256");
  for (const f of files) {
    const path = join(root, f);
    hash.update(`${f}\0`);
    hash.update(existsSync(path) ? readFileSync(path) : "(deleted)");
  }
  hash.update(base);
  return hash.digest("hex");
}

/** True when the doc was saved after every changed file still on disk. */
function docNewerThan(root, files) {
  const doc = join(root, DOC);
  if (!existsSync(doc)) return false;
  const docTime = statSync(doc).mtimeMs;
  return files.every((f) => {
    const path = join(root, f);
    return !existsSync(path) || statSync(path).mtimeMs <= docTime;
  });
}

function save(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state));
}

function safe(id) {
  return String(id).replace(/[^A-Za-z0-9_-]/g, "_");
}
