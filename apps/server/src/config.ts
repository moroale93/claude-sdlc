import path from "node:path";
import { fileURLToPath } from "node:url";

/** Monorepo root (3 levels up from src/ or dist/). */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${raw}`);
  }
  return value;
}

export const config = {
  root: ROOT,
  /** Loopback only: the server launches agents that write to disk. */
  host: process.env.FOUNDRY_HOST ?? "127.0.0.1",
  port: intFromEnv("FOUNDRY_PORT", 4317),
  dbFile: process.env.FOUNDRY_DB ?? path.join(ROOT, ".foundry", "foundry.db"),
  agentsDir: process.env.FOUNDRY_AGENTS_DIR ?? path.join(ROOT, ".claude", "agents"),
  maxConcurrent: intFromEnv("FOUNDRY_MAX_CONCURRENT", 3),
  /** One git worktree per work item, outside the target repositories. */
  worktreesDir: process.env.FOUNDRY_WORKTREES_DIR ?? path.join(ROOT, ".foundry", "worktrees"),
  /**
   * New repositories (work items started without one) are created here, and a bare repository
   * name is looked up here. Default: the folder that holds Foundry's own checkout.
   */
  projectsDir: path.resolve(process.env.FOUNDRY_PROJECTS_DIR ?? path.dirname(ROOT)),
};
