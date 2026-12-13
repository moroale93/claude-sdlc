import { z } from "zod";

// ─── Runs ──────────────────────────────────────────────────────────────────────

/** Lifecycle of a single agent run (one agent turn, possibly resuming a session). */
export const RunStatus = z.enum(["queued", "running", "succeeded", "failed", "stopped"]);
export type RunStatus = z.infer<typeof RunStatus>;

export const TERMINAL_STATUSES: readonly RunStatus[] = ["succeeded", "failed", "stopped"];

/** Agent defined in `.claude/agents/<name>.md` (native Claude Code format + Foundry fields). */
export const AgentInfo = z.object({
  name: z.string(),
  description: z.string(),
  /** Claude Code tools the agent may use (e.g. Read, Edit, Bash). */
  tools: z.array(z.string()),
  /** Model alias or id; `undefined` = CLI default. */
  model: z.string().optional(),
  maxTurns: z.number().int().positive(),
  maxBudgetUsd: z.number().positive(),
  /** Project skills the agent may use: all of them, a named subset, or none. */
  skills: z.union([z.literal("all"), z.array(z.string())]).optional(),
});
export type AgentInfo = z.infer<typeof AgentInfo>;

export const CreateRunRequest = z.object({
  agent: z.string().min(1),
  prompt: z.string().min(1).max(20_000),
  /** Absolute folder the agent works in. */
  cwd: z.string().min(1),
});
export type CreateRunRequest = z.infer<typeof CreateRunRequest>;

// ─── SDLC stages (AI-native SDLC playbook) ────────────────────────────────────

/**
 * Playbook stages. Each one leaves a committed artifact under `intent/<slug>/`:
 * intent.md → spec.md (product design) → architecture.md (technical design) → plan.md →
 * build.md + code diff → test-report.md → review.md + pr.md.
 * `done` is the Maintain stage: the work is approved and can be merged or followed up.
 */
export const Stage = z.enum([
  "intent",
  "spec",
  "architecture",
  "plan",
  "build",
  "test",
  "review",
  "done",
]);
export type Stage = z.infer<typeof Stage>;

export const Run = z.object({
  id: z.string(),
  agent: z.string(),
  prompt: z.string(),
  cwd: z.string(),
  status: RunStatus,
  sessionId: z.string().nullable(),
  model: z.string().nullable(),
  costUsd: z.number().nullable(),
  numTurns: z.number().int().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  error: z.string().nullable(),
  /** Work item and stage this run belongs to (null for ad-hoc runs). */
  workItemId: z.string().nullable(),
  stage: Stage.nullable(),
  /** Previous turn of the same session, when this run resumes it. */
  parentRunId: z.string().nullable(),
  /** ISO-8601 timestamps (UTC). */
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
});
export type Run = z.infer<typeof Run>;

export const ReplyRequest = z.object({ message: z.string().min(1).max(20_000) });
export type ReplyRequest = z.infer<typeof ReplyRequest>;

/**
 * Reply to a work item's questions: one answer per pending question, in order (an empty answer
 * leaves that question to the agent's judgment), and/or a free message.
 */
export const WorkItemReplyRequest = z
  .object({
    answers: z.array(z.string().max(20_000)).max(50).optional(),
    message: z.string().max(20_000).optional(),
  })
  .refine((r) => [...(r.answers ?? []), r.message ?? ""].some((s) => s.trim()), {
    message: "Answer at least one question",
  });
export type WorkItemReplyRequest = z.infer<typeof WorkItemReplyRequest>;

// ─── Work items ───────────────────────────────────────────────────────────────

/**
 * - drafting: an agent (or the verification command) is working on the current stage
 * - needs_input: the agent asked questions and waits for a reply
 * - awaiting_approval: the stage artifact is committed and the stage gate is open
 * - done: the code owner approved the change (stage `done`); it can be merged
 * - merged: the branch was merged into its base branch
 * - rejected: closed at a gate
 * - failed: the last run failed; can be retried
 */
export const WorkItemStatus = z.enum([
  "drafting",
  "needs_input",
  "awaiting_approval",
  "done",
  "merged",
  "rejected",
  "failed",
]);
export type WorkItemStatus = z.infer<typeof WorkItemStatus>;

/** Human role that owns a gate (playbook roles). */
export const ApproverRole = z.enum(["product-owner", "engineer", "tech-lead", "code-owner"]);
export type ApproverRole = z.infer<typeof ApproverRole>;

export const WorkItem = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  /** The originator's request, in their own words. */
  idea: z.string(),
  repoPath: z.string(),
  worktreePath: z.string(),
  branch: z.string(),
  /** Branch and commit the work item started from (the diff is computed against baseSha). */
  baseBranch: z.string(),
  baseSha: z.string(),
  /** Work item this one follows up (Maintain: incident → new intent). */
  parentId: z.string().nullable(),
  stage: Stage,
  status: WorkItemStatus,
  /** Questions the agent is waiting on (status needs_input). */
  pendingQuestions: z.array(z.string()),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** When the current stage started, for elapsed-time metrics. */
  stageEnteredAt: z.string(),
  /** Build → test round trips (verification failures and requested changes). */
  buildAttempts: z.number().int(),
  mergedSha: z.string().nullable(),
  /** Pull request opened with the GitHub CLI, when available. */
  prUrl: z.string().nullable(),
});
export type WorkItem = z.infer<typeof WorkItem>;

export const CreateWorkItemRequest = z.object({
  idea: z.string().min(1).max(20_000),
  /**
   * Target repository: a path to any folder inside an existing git repository, or a bare name
   * of a repository in the projects folder (created if it doesn't exist). Empty or missing: a
   * new repository is created in the projects folder, named after the work item.
   */
  repo: z.string().trim().max(1_000).optional(),
  title: z.string().min(1).max(120).optional(),
  /** Follow-up of an earlier work item (e.g. an incident on shipped work). */
  parentId: z.string().optional(),
});
export type CreateWorkItemRequest = z.infer<typeof CreateWorkItemRequest>;

/** A repository the user can pick for a new work item. */
export const RepoInfo = z.object({
  name: z.string(),
  path: z.string(),
  /** Work items that targeted it (0 for repositories only found in the projects folder). */
  workItems: z.number().int(),
  lastUsedAt: z.string().nullable(),
});
export type RepoInfo = z.infer<typeof RepoInfo>;

export const RepoList = z.object({
  /** Where new repositories are created and bare names are looked up. */
  projectsDir: z.string(),
  /** Recently used first, then the rest of the projects folder by name. */
  repos: z.array(RepoInfo),
});
export type RepoList = z.infer<typeof RepoList>;

/** A committed version of a stage document (intent.md, spec.md, architecture.md, ...). */
export const Artifact = z.object({
  workItemId: z.string(),
  stage: Stage,
  version: z.number().int().positive(),
  /** Path relative to the worktree root. */
  path: z.string(),
  content: z.string(),
  commitSha: z.string(),
  runId: z.string(),
  /** Verifier / reviewer verdict on this version ("none" for documents). */
  verdict: z.enum(["pass", "fail", "none"]),
  createdAt: z.string(),
});
export type Artifact = z.infer<typeof Artifact>;

export const GateDecisionKind = z.enum(["accept", "changes", "reject"]);
export type GateDecisionKind = z.infer<typeof GateDecisionKind>;

/** A reviewer's comment on a passage of the document under review. */
export const ReviewAnnotation = z.object({
  /** The selected text, as shown in the UI. */
  quote: z.string().trim().min(1).max(2_000),
  comment: z.string().trim().min(1).max(5_000),
});
export type ReviewAnnotation = z.infer<typeof ReviewAnnotation>;

export const GateRequest = z.object({
  decision: GateDecisionKind,
  /**
   * "changes" and "reject" need a comment or at least one annotation: they are sent to the
   * agent and recorded as the reason.
   */
  comment: z.string().max(20_000).optional(),
  annotations: z.array(ReviewAnnotation).max(100).optional(),
});
export type GateRequest = z.infer<typeof GateRequest>;

export const GateDecision = z.object({
  workItemId: z.string(),
  stage: Stage,
  artifactVersion: z.number().int(),
  decision: GateDecisionKind,
  role: ApproverRole,
  approver: z.string(),
  comment: z.string().nullable(),
  commitSha: z.string(),
  /** When the draft was committed (gate opened) and when it was decided. */
  openedAt: z.string(),
  decidedAt: z.string(),
});
export type GateDecision = z.infer<typeof GateDecision>;

/** Output of the repository's verification command (Test stage). */
export const Verification = z.object({
  workItemId: z.string(),
  attempt: z.number().int(),
  command: z.string(),
  exitCode: z.number().int().nullable(),
  passed: z.boolean(),
  /** Tail of stdout+stderr. */
  output: z.string(),
  durationMs: z.number(),
  createdAt: z.string(),
});
export type Verification = z.infer<typeof Verification>;

export const WorkItemDetail = z.object({
  item: WorkItem,
  runs: z.array(Run),
  artifacts: z.array(Artifact),
  gates: z.array(GateDecision),
  verifications: z.array(Verification),
  /** Follow-up work items (incidents filed against this one). */
  children: z.array(WorkItem),
});
export type WorkItemDetail = z.infer<typeof WorkItemDetail>;

/** Code changes of the work item's branch, excluding its `intent/` documents. */
export const WorkItemDiff = z.object({
  baseSha: z.string(),
  headSha: z.string(),
  stat: z.string(),
  patch: z.string(),
  truncated: z.boolean(),
});
export type WorkItemDiff = z.infer<typeof WorkItemDiff>;

/** Restart a work item from a stage: that stage and every later one start over. */
export const RestartRequest = z.object({
  stage: Stage.exclude(["done"]),
  /** Why, recorded in the restart commit. */
  comment: z.string().trim().max(5_000).optional(),
});
export type RestartRequest = z.infer<typeof RestartRequest>;

export const IncidentRequest = z.object({
  description: z.string().min(1).max(20_000),
  title: z.string().min(1).max(120).optional(),
});
export type IncidentRequest = z.infer<typeof IncidentRequest>;

// ─── Metrics (Phase 5) ────────────────────────────────────────────────────────

export const StageMetrics = z.object({
  stage: Stage,
  runs: z.number().int(),
  costUsd: z.number(),
  /** Agent wall-clock time, summed. */
  agentMs: z.number(),
  gates: z.number().int(),
  accepted: z.number().int(),
  changesRequested: z.number().int(),
  rejected: z.number().int(),
  /** Median time a draft waited for a human decision. */
  medianGateWaitMs: z.number().nullable(),
  /** Share of gates accepted at the first draft. */
  firstPassRate: z.number().nullable(),
});
export type StageMetrics = z.infer<typeof StageMetrics>;

export const Metrics = z.object({
  workItems: z.object({
    total: z.number().int(),
    byStatus: z.record(z.string(), z.number().int()),
    inProgress: z.number().int(),
  }),
  totals: z.object({
    costUsd: z.number(),
    runs: z.number().int(),
    failedRuns: z.number().int(),
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
  }),
  /** Median idea → code-owner approval, for items that reached `done`. */
  medianCycleTimeMs: z.number().nullable(),
  /** Share of verification runs that passed. */
  verificationPassRate: z.number().nullable(),
  stages: z.array(StageMetrics),
  /** Per work item cost, most expensive first. */
  costByWorkItem: z.array(
    z.object({ id: z.string(), title: z.string(), status: WorkItemStatus, costUsd: z.number() }),
  ),
});
export type Metrics = z.infer<typeof Metrics>;

/**
 * What a stage agent must return (enforced with the SDK's JSON-schema output):
 * either questions for the human, or the full document.
 */
export const StageOutput = z.object({
  status: z.enum(["questions", "draft"]),
  questions: z.array(z.string()).default([]),
  /** Full markdown document when status is "draft". */
  document: z.string().default(""),
  /** Short title for the work item (intent stage). */
  title: z.string().optional(),
  /** Concerns the human must resolve (e.g. conflicting policies), also listed in the doc. */
  concerns: z.array(z.string()).default([]),
  /** Verifier / reviewer judgement; "none" for drafting stages. */
  verdict: z.enum(["pass", "fail", "none"]).default("none"),
});
export type StageOutput = z.infer<typeof StageOutput>;

// ─── Events ───────────────────────────────────────────────────────────────────

/** Normalised events emitted by a run (independent of the SDK message format). */
export const AgentEvent = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("init"),
    sessionId: z.string(),
    model: z.string(),
    tools: z.array(z.string()),
    cwd: z.string(),
  }),
  z.object({
    kind: z.literal("text"),
    text: z.string(),
    parentToolUseId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("tool_use"),
    toolUseId: z.string(),
    name: z.string(),
    input: z.unknown(),
    parentToolUseId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("tool_result"),
    toolUseId: z.string(),
    isError: z.boolean(),
    content: z.string(),
    parentToolUseId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("permission_denied"),
    tool: z.string(),
    reason: z.string(),
  }),
  z.object({
    kind: z.literal("result"),
    subtype: z.string(),
    isError: z.boolean(),
    text: z.string().nullable(),
    /** JSON returned when the run asked for structured output. */
    structuredOutput: z.unknown().optional(),
    costUsd: z.number(),
    numTurns: z.number().int(),
    durationMs: z.number(),
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    errors: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("error"),
    message: z.string(),
  }),
]);
export type AgentEvent = z.infer<typeof AgentEvent>;

/** Persisted event: numbered and timestamped. */
export const StoredEvent = z.object({
  runId: z.string(),
  seq: z.number().int(),
  ts: z.string(),
  event: AgentEvent,
});
export type StoredEvent = z.infer<typeof StoredEvent>;

/** Server → client WebSocket messages. */
export const WsMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run"), run: Run }),
  z.object({ type: z.literal("event"), event: StoredEvent }),
  z.object({ type: z.literal("workItem"), item: WorkItem }),
  z.object({ type: z.literal("workItemDeleted"), id: z.string() }),
]);
export type WsMessage = z.infer<typeof WsMessage>;
