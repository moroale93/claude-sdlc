import path from "node:path";

export interface GuardContext {
  /** The run's folder, already resolved to an absolute path. */
  cwd: string;
  /** Tools allowed by the agent definition. */
  allowedTools: readonly string[];
}

export type GuardDecision = { allow: true } | { allow: false; reason: string };

/** Tools that read or write a path: the input field holding it. */
const PATH_FIELDS: Record<string, readonly string[]> = {
  Read: ["file_path"],
  Write: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Glob: ["path"],
  Grep: ["path"],
};

/**
 * Bash commands always refused. A best-effort safety net, not a sandbox: isolation comes from
 * per-work-item worktrees (and, beyond this app, containers).
 */
const BLOCKED_BASH: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /(^|[\s;&|(])sudo\b/, reason: "sudo is not allowed" },
  {
    pattern:
      /\brm\s+(-[a-zA-Z]+\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-[a-zA-Z]+\s+)*(\/|~|\$HOME)(\s|\/?\*?(\s|$)|$)/,
    reason: "recursive rm on / or the home folder is not allowed",
  },
  { pattern: /\bgit\s+push\b/, reason: "git push is done by Foundry, not by the agent" },
  {
    pattern:
      /\bgit\s+(commit|switch|checkout|reset|rebase|merge|worktree|stash|branch\s+-[dDmM])\b/,
    reason: "commits and branches are managed by Foundry: leave your changes uncommitted",
  },
  {
    pattern: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/,
    reason: "running downloaded scripts is not allowed",
  },
  { pattern: /\bchmod\s+(-R\s+)?777\b/, reason: "chmod 777 is not allowed" },
  { pattern: /\bmkfs(\.\w+)?\b|\bdd\s+if=/, reason: "disk operations are not allowed" },
  { pattern: /:\(\)\s*\{\s*:\|:&\s*\};:/, reason: "fork bomb" },
];

export function isInside(cwd: string, target: string): boolean {
  const resolved = path.resolve(cwd, target);
  const rel = path.relative(cwd, resolved);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function asRecord(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {};
}

/** Decides whether an agent tool call may proceed. Pure function. */
export function evaluateToolCall(tool: string, input: unknown, ctx: GuardContext): GuardDecision {
  if (!ctx.allowedTools.includes(tool)) {
    return { allow: false, reason: `tool ${tool} is not one of the agent's tools` };
  }

  const fields = asRecord(input);

  for (const field of PATH_FIELDS[tool] ?? []) {
    const value = fields[field];
    if (typeof value === "string" && value.length > 0 && !isInside(ctx.cwd, value)) {
      return { allow: false, reason: `${tool} outside the run folder: ${value}` };
    }
  }

  if (tool === "Bash") {
    const command = typeof fields.command === "string" ? fields.command : "";
    for (const { pattern, reason } of BLOCKED_BASH) {
      if (pattern.test(command)) return { allow: false, reason };
    }
  }

  return { allow: true };
}
