import type { RunStatus, Stage, WorkItemStatus } from "@foundry/shared";

export const formatCost = (usd: number | null | undefined) =>
  usd == null ? "—" : `$${usd < 0.01 && usd > 0 ? usd.toFixed(4) : usd.toFixed(2)}`;

export const formatTokens = (n: number | null | undefined) => {
  if (n == null) return "—";
  if (n < 1000) return String(n);
  return n < 1_000_000 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(2)}M`;
};

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const STATUS_LABEL: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  stopped: "Stopped",
};

export const STATUS_STYLE: Record<RunStatus, { dot: string; badge: string }> = {
  queued: { dot: "bg-zinc-400", badge: "bg-zinc-100 text-zinc-700 ring-zinc-300" },
  running: { dot: "bg-sky-500 animate-pulse", badge: "bg-sky-50 text-sky-700 ring-sky-200" },
  succeeded: { dot: "bg-emerald-500", badge: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  failed: { dot: "bg-rose-500", badge: "bg-rose-50 text-rose-700 ring-rose-200" },
  stopped: { dot: "bg-amber-500", badge: "bg-amber-50 text-amber-800 ring-amber-200" },
};

/** One-line summary of a tool input. */
export function summarizeToolInput(tool: string, input: unknown, cwd: string): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const rel = (p: unknown) =>
    typeof p === "string" ? (p.startsWith(`${cwd}/`) ? p.slice(cwd.length + 1) : p) : "";
  switch (tool) {
    case "Bash":
      return String(i.command ?? "");
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
      return rel(i.file_path);
    case "Glob":
    case "Grep":
      return [i.pattern, i.path && `in ${rel(i.path)}`].filter(Boolean).join(" ");
    default:
      return JSON.stringify(input);
  }
}

export const STAGES: readonly { stage: Stage; label: string; artifact: string }[] = [
  { stage: "intent", label: "Plan", artifact: "intent.md" },
  { stage: "spec", label: "Product design", artifact: "spec.md" },
  { stage: "architecture", label: "Architecture", artifact: "architecture.md" },
  { stage: "plan", label: "Build plan", artifact: "plan.md" },
  { stage: "build", label: "Build", artifact: "build.md" },
  { stage: "test", label: "Test", artifact: "test-report.md" },
  { stage: "review", label: "Review", artifact: "review.md" },
  { stage: "done", label: "Done", artifact: "" },
];

export const stageLabel = (stage: Stage) => STAGES.find((s) => s.stage === stage)?.label ?? stage;

export const ITEM_STATUS_LABEL: Record<WorkItemStatus, string> = {
  drafting: "Agent working",
  needs_input: "Needs your input",
  awaiting_approval: "Awaiting approval",
  done: "Approved",
  merged: "Merged",
  rejected: "Rejected",
  failed: "Failed",
};

export const ITEM_STATUS_STYLE: Record<WorkItemStatus, { dot: string; badge: string }> = {
  drafting: { dot: "bg-sky-500 animate-pulse", badge: "bg-sky-50 text-sky-700 ring-sky-200" },
  needs_input: { dot: "bg-violet-500", badge: "bg-violet-50 text-violet-700 ring-violet-200" },
  awaiting_approval: { dot: "bg-amber-500", badge: "bg-amber-50 text-amber-800 ring-amber-200" },
  done: { dot: "bg-emerald-500", badge: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  merged: { dot: "bg-emerald-700", badge: "bg-emerald-100 text-emerald-800 ring-emerald-300" },
  rejected: { dot: "bg-zinc-400", badge: "bg-zinc-100 text-zinc-600 ring-zinc-300" },
  failed: { dot: "bg-rose-500", badge: "bg-rose-50 text-rose-700 ring-rose-200" },
};

/** Statuses where the next move is a human's. */
export const NEEDS_HUMAN: readonly WorkItemStatus[] = [
  "needs_input",
  "awaiting_approval",
  "failed",
];

export const ROLE_LABEL: Record<string, string> = {
  "product-owner": "Product owner",
  engineer: "Engineer",
  "tech-lead": "Tech lead",
  "code-owner": "Code owner",
};

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Role that owns each stage gate (null: no human gate, the stage flows into the next). */
export const GATE_ROLE: Record<Stage, string | null> = {
  intent: "product-owner",
  spec: "product-owner",
  architecture: "tech-lead",
  plan: "engineer",
  build: null,
  test: "tech-lead",
  review: "code-owner",
  done: null,
};

export const STAGE_AGENT: Record<Stage, string | null> = {
  intent: "intake",
  spec: "designer",
  architecture: "architect",
  plan: "planner",
  build: "implementer",
  test: "verifier",
  review: "reviewer",
  done: null,
};

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 8) : "—");
