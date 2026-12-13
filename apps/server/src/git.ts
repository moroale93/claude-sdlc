import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface GitIdentity {
  name: string;
  email: string;
}

/** Identity of Foundry's own commits (drafts written for an agent). */
export const FOUNDRY_IDENTITY: GitIdentity = { name: "Agent Foundry", email: "foundry@localhost" };

export class GitError extends Error {}

/**
 * Runs git without a shell. Foundry commits are never signed: drafts are authored by Foundry,
 * not by the user's key, and a signing prompt would block a headless pipeline.
 */
async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<string> {
  try {
    const { stdout } = await exec("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      env: { ...process.env, ...env },
      maxBuffer: 20 * 1024 * 1024,
    });
    return stdout.trimEnd(); // keep leading spaces: `git diff --stat` aligns with them
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new GitError(`git ${args[0]} failed: ${(e.stderr || e.message).trim()}`);
  }
}

/** Root of the git repository containing `dir`. */
export async function repoRoot(dir: string): Promise<string> {
  try {
    await fs.access(dir);
  } catch {
    throw new GitError(`Folder does not exist: ${dir}`);
  }
  try {
    return await git(dir, ["rev-parse", "--show-toplevel"]);
  } catch {
    throw new GitError(`Not inside a git repository: ${dir}`);
  }
}

/** The user's configured git identity, used to record who approved a gate. */
export async function userIdentity(repo: string): Promise<GitIdentity> {
  const read = (key: string) => git(repo, ["config", "--get", key]).catch(() => "");
  const [name, email] = await Promise.all([read("user.name"), read("user.email")]);
  return { name: name || "Unknown approver", email: email || "unknown@localhost" };
}

export async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

/** Creates `branch` from the repo's current HEAD, checked out in a new worktree. */
export async function addWorktree(repo: string, worktreePath: string, branch: string) {
  await fs.mkdir(path.dirname(worktreePath), { recursive: true });
  await git(repo, ["worktree", "add", "-b", branch, worktreePath, "HEAD"]);
}

/** Removes a worktree and its branch (used to roll back a work item that failed to start). */
/**
 * Creates a git repository in `dir` (which must not exist yet) on branch `main`, with one
 * commit by Foundry holding `files`: a work item needs a commit to branch from.
 */
export async function initRepo(
  dir: string,
  files: { path: string; content: string }[],
  message: string,
): Promise<string> {
  await fs.mkdir(path.dirname(dir), { recursive: true });
  await fs.mkdir(dir); // fails if it exists: never take over someone else's folder
  await git(dir, ["init", "-q", "-b", "main"]);
  return commitFiles(dir, files, { message, author: FOUNDRY_IDENTITY });
}

export async function removeWorktree(repo: string, worktreePath: string, branch: string) {
  await git(repo, ["worktree", "remove", "--force", worktreePath]).catch(() => undefined);
  await git(repo, ["branch", "-D", branch]).catch(() => undefined);
}

export interface CommitOptions {
  message: string;
  author: GitIdentity;
  /** Git trailers, e.g. { "Approved-by": "Ada <ada@x>" }. */
  trailers?: Record<string, string>;
}

function commitArgs({ message, author, trailers = {} }: CommitOptions): string[] {
  return [
    "commit",
    "-m",
    message,
    `--author=${author.name} <${author.email}>`,
    ...Object.entries(trailers).flatMap(([k, v]) => ["--trailer", `${k}: ${v}`]),
  ];
}

const committerEnv = {
  GIT_COMMITTER_NAME: FOUNDRY_IDENTITY.name,
  GIT_COMMITTER_EMAIL: FOUNDRY_IDENTITY.email,
};

/**
 * Writes the files in the worktree and commits only those paths. Returns the commit SHA.
 * Repository hooks still run: a failing pre-commit hook fails the commit.
 */
export async function commitFiles(
  worktree: string,
  files: { path: string; content: string }[],
  options: CommitOptions,
): Promise<string> {
  const root = path.resolve(worktree);
  for (const f of files) {
    const file = path.resolve(root, f.path);
    if (!file.startsWith(root + path.sep)) {
      throw new GitError(`Refusing to write outside the worktree: ${f.path}`);
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, f.content.endsWith("\n") ? f.content : `${f.content}\n`);
  }
  const paths = files.map((f) => f.path);
  await git(worktree, ["add", "--", ...paths]);
  await git(worktree, [...commitArgs(options), "--allow-empty", "--", ...paths], committerEnv);
  return git(worktree, ["rev-parse", "HEAD"]);
}

export function commitFile(
  worktree: string,
  relPath: string,
  content: string,
  options: CommitOptions,
): Promise<string> {
  return commitFiles(worktree, [{ path: relPath, content }], options);
}

/** Records a decision (e.g. a gate approval) as an empty commit. Returns the commit SHA. */
export async function commitEmpty(worktree: string, options: CommitOptions): Promise<string> {
  await git(worktree, [...commitArgs(options), "--allow-empty"], committerEnv);
  return git(worktree, ["rev-parse", "HEAD"]);
}

/** Moves the worktree's branch back to `sha`, dropping later commits and any uncommitted file. */
export async function resetHard(worktree: string, sha: string): Promise<void> {
  await git(worktree, ["reset", "--hard", "-q", sha]);
  await git(worktree, ["clean", "-fdq"]); // untracked leftovers; ignored files are kept
}

/** Content of `relPath` at commit `sha`, or null when the file does not exist there. */
export async function showFile(repo: string, sha: string, relPath: string): Promise<string | null> {
  try {
    const { stdout } = await exec("git", ["show", `${sha}:${relPath}`], {
      cwd: repo,
      maxBuffer: 5 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

/** Current branch name (or "HEAD" when detached) and commit of a checkout. */
export async function head(repo: string): Promise<{ branch: string; sha: string }> {
  const [branch, sha] = await Promise.all([
    git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(repo, ["rev-parse", "HEAD"]),
  ]);
  return { branch, sha };
}

export async function isClean(repo: string): Promise<boolean> {
  return (await git(repo, ["status", "--porcelain"])) === "";
}

/**
 * Stages every change in the worktree (new, modified, deleted files) and commits it.
 * Returns the SHA, or null when there was nothing to commit.
 */
export async function commitAll(worktree: string, options: CommitOptions): Promise<string | null> {
  await git(worktree, ["add", "-A"]);
  try {
    await git(worktree, ["diff", "--cached", "--quiet"]);
    return null; // exit 0: nothing staged
  } catch {
    // exit 1: there are staged changes
  }
  await git(worktree, commitArgs(options), committerEnv);
  return git(worktree, ["rev-parse", "HEAD"]);
}

const DIFF_LIMIT = 200_000;
/** Pathspec that hides the work item documents from the code diff. */
const CODE_ONLY = [".", ":(exclude)intent"];

/** Code changes between `baseSha` and the worktree's HEAD. */
export async function diff(worktree: string, baseSha: string) {
  const headSha = await git(worktree, ["rev-parse", "HEAD"]);
  const [stat, patch] = await Promise.all([
    git(worktree, ["diff", "--stat", baseSha, headSha, "--", ...CODE_ONLY]),
    git(worktree, ["diff", baseSha, headSha, "--", ...CODE_ONLY]),
  ]);
  const truncated = patch.length > DIFF_LIMIT;
  return {
    baseSha,
    headSha,
    stat,
    patch: truncated ? patch.slice(0, DIFF_LIMIT) : patch,
    truncated,
  };
}

/** Names of files changed since `baseSha`, excluding the work item documents. */
export async function changedFiles(worktree: string, baseSha: string): Promise<string[]> {
  const out = await git(worktree, ["diff", "--name-only", baseSha, "HEAD", "--", ...CODE_ONLY]);
  return out ? out.split("\n") : [];
}

/**
 * Merges `branch` into `baseBranch` in the main checkout with a merge commit authored by the
 * approver. Refuses when that checkout is on another branch or has uncommitted changes, so a
 * human's work in progress is never touched. A conflicting merge is aborted.
 */
export async function mergeBranch(
  repo: string,
  branch: string,
  baseBranch: string,
  options: CommitOptions,
): Promise<string> {
  const current = await head(repo);
  if (current.branch !== baseBranch) {
    throw new GitError(
      `The repository is on "${current.branch}", not "${baseBranch}": check out ${baseBranch} to merge`,
    );
  }
  if (!(await isClean(repo))) {
    throw new GitError("The repository has uncommitted changes: commit or stash them to merge");
  }
  const human = {
    GIT_AUTHOR_NAME: options.author.name,
    GIT_AUTHOR_EMAIL: options.author.email,
    ...committerEnv,
  };
  const trailers = Object.entries(options.trailers ?? {}).map(([k, v]) => `${k}: ${v}`);
  const message = [options.message, trailers.join("\n")].filter(Boolean).join("\n\n");
  try {
    await git(repo, ["merge", "--no-ff", "-m", message, branch], human);
  } catch (err) {
    await git(repo, ["merge", "--abort"]).catch(() => undefined);
    throw err;
  }
  return git(repo, ["rev-parse", "HEAD"]);
}

/** Whether the GitHub CLI is installed (enables "Open pull request"). */
export async function hasGh(): Promise<boolean> {
  try {
    await exec("gh", ["--version"]);
    return true;
  } catch {
    return false;
  }
}

/** Pushes the branch to `origin` and opens a pull request with the GitHub CLI. Returns its URL. */
export async function openPullRequest(
  worktree: string,
  branch: string,
  baseBranch: string,
  title: string,
  body: string,
): Promise<string> {
  await git(worktree, ["push", "-u", "origin", branch]);
  try {
    const { stdout } = await exec(
      "gh",
      ["pr", "create", "--head", branch, "--base", baseBranch, "--title", title, "--body", body],
      { cwd: worktree },
    );
    return stdout.trim().split("\n").at(-1) ?? "";
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new GitError(`gh pr create failed: ${(e.stderr || e.message).trim()}`);
  }
}

/** `git log` of the branch with trailers, for tests and the audit view. */
export async function log(worktree: string, count = 20): Promise<string> {
  return git(worktree, ["log", `-${count}`, "--format=%H%n%an <%ae>%n%cn%n%B%n---"]);
}
