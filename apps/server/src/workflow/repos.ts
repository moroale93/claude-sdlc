import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RepoInfo, RepoList } from "@foundry/shared";

/**
 * Where a new work item's code lives:
 * - `existing`: a folder inside a git repository (resolved to its root by the caller);
 * - `new`: a repository Foundry creates in the projects folder.
 */
export type RepoTarget = { kind: "existing"; dir: string } | { kind: "new"; dir: string };

/** A folder name usable as is: letters, digits, dot, dash, underscore; no leading dot. */
const BARE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Folder name for a new repository, from the work item's title or request. */
export function repoNameFrom(text: string): string {
  const name = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return name || "app";
}

/**
 * Reads the repository field of a new work item.
 * - empty: a new repository named after `nameHint`, made unique in `projectsDir`;
 * - a bare name: that folder of `projectsDir` if it exists, otherwise a new repository there;
 * - anything else is a path (absolute, `~/…`, or relative to `projectsDir`) to an existing one.
 */
export async function resolveRepoTarget(
  input: string | undefined,
  projectsDir: string,
  nameHint: string,
): Promise<RepoTarget> {
  const value = input?.trim() ?? "";
  if (!value) {
    return { kind: "new", dir: await freeDir(projectsDir, repoNameFrom(nameHint)) };
  }
  if (BARE_NAME.test(value) && value !== "." && value !== "..") {
    const dir = path.join(projectsDir, value);
    return (await exists(dir)) ? { kind: "existing", dir } : { kind: "new", dir };
  }
  const expanded = value === "~" || value.startsWith("~/") ? os.homedir() + value.slice(1) : value;
  return { kind: "existing", dir: path.resolve(projectsDir, expanded) };
}

/**
 * Repositories to offer for a new work item: those used by earlier work items (most recent
 * first), then the git repositories directly inside `projectsDir`, by name.
 */
export async function listRepos(
  projectsDir: string,
  used: { path: string; workItems: number; lastUsedAt: string }[],
): Promise<RepoList> {
  const repos: RepoInfo[] = used
    .filter((u) => u.path)
    .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
    .map((u) => ({ ...u, name: path.basename(u.path) }));
  const known = new Set(repos.map((r) => r.path));

  let entries: string[] = [];
  try {
    entries = (await fs.readdir(projectsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    // No projects folder yet: only the repositories used before.
  }
  for (const name of entries) {
    const dir = path.join(projectsDir, name);
    if (known.has(dir) || !(await exists(path.join(dir, ".git")))) continue;
    repos.push({ name, path: dir, workItems: 0, lastUsedAt: null });
  }
  return { projectsDir, repos };
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** `dir/name`, or `dir/name-2`, `dir/name-3`… if taken. */
async function freeDir(dir: string, name: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = path.join(dir, n === 1 ? name : `${name}-${n}`);
    if (!(await exists(candidate))) return candidate;
  }
}
