import type Database from "better-sqlite3";
import type { Artifact, GateDecision, Stage, Verification, WorkItem } from "@foundry/shared";

export type WorkItemPatch = Partial<
  Pick<
    WorkItem,
    | "title"
    | "stage"
    | "status"
    | "pendingQuestions"
    | "error"
    | "stageEnteredAt"
    | "buildAttempts"
    | "mergedSha"
    | "prUrl"
  >
>;

interface WorkItemRow {
  id: string;
  slug: string;
  title: string;
  idea: string;
  repo_path: string;
  worktree_path: string;
  branch: string;
  base_branch: string;
  base_sha: string;
  parent_id: string | null;
  build_attempts: number;
  merged_sha: string | null;
  pr_url: string | null;
  stage: WorkItem["stage"];
  status: WorkItem["status"];
  pending_questions: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  stage_entered_at: string;
}

const toItem = (r: WorkItemRow): WorkItem => ({
  id: r.id,
  slug: r.slug,
  title: r.title,
  idea: r.idea,
  repoPath: r.repo_path,
  worktreePath: r.worktree_path,
  branch: r.branch,
  baseBranch: r.base_branch,
  baseSha: r.base_sha,
  parentId: r.parent_id,
  buildAttempts: r.build_attempts,
  mergedSha: r.merged_sha,
  prUrl: r.pr_url,
  stage: r.stage,
  status: r.status,
  pendingQuestions: JSON.parse(r.pending_questions) as string[],
  error: r.error,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  stageEnteredAt: r.stage_entered_at,
});

const PATCH_COLUMNS: Record<keyof WorkItemPatch, string> = {
  title: "title",
  stage: "stage",
  status: "status",
  pendingQuestions: "pending_questions",
  error: "error",
  stageEnteredAt: "stage_entered_at",
  buildAttempts: "build_attempts",
  mergedSha: "merged_sha",
  prUrl: "pr_url",
};

interface ArtifactRow {
  work_item_id: string;
  stage: Stage;
  version: number;
  path: string;
  content: string;
  commit_sha: string;
  run_id: string;
  verdict: Artifact["verdict"];
  created_at: string;
}

const toArtifact = (r: ArtifactRow): Artifact => ({
  workItemId: r.work_item_id,
  stage: r.stage,
  version: r.version,
  path: r.path,
  content: r.content,
  commitSha: r.commit_sha,
  runId: r.run_id,
  verdict: r.verdict,
  createdAt: r.created_at,
});

interface GateRow {
  work_item_id: string;
  stage: Stage;
  artifact_version: number;
  decision: GateDecision["decision"];
  role: GateDecision["role"];
  approver: string;
  comment: string | null;
  commit_sha: string;
  opened_at: string;
  decided_at: string;
}

const toGate = (r: GateRow): GateDecision => ({
  workItemId: r.work_item_id,
  stage: r.stage,
  artifactVersion: r.artifact_version,
  decision: r.decision,
  role: r.role,
  approver: r.approver,
  comment: r.comment,
  commitSha: r.commit_sha,
  openedAt: r.opened_at,
  decidedAt: r.decided_at,
});

/** Persistence for work items, their committed documents and gate decisions. */
export class WorkItemStore {
  constructor(private readonly db: Database.Database) {}

  insert(item: WorkItem): WorkItem {
    this.db
      .prepare(
        `INSERT INTO work_items (id, slug, title, idea, repo_path, worktree_path, branch,
           base_branch, base_sha, parent_id, build_attempts, merged_sha, pr_url, stage, status,
           pending_questions, error, created_at, updated_at, stage_entered_at)
         VALUES (@id, @slug, @title, @idea, @repoPath, @worktreePath, @branch,
           @baseBranch, @baseSha, @parentId, @buildAttempts, @mergedSha, @prUrl, @stage, @status,
           @pendingQuestions, @error, @createdAt, @updatedAt, @stageEnteredAt)`,
      )
      .run({ ...item, pendingQuestions: JSON.stringify(item.pendingQuestions) });
    return this.get(item.id)!;
  }

  get(id: string): WorkItem | undefined {
    const row = this.db.prepare(`SELECT * FROM work_items WHERE id = ?`).get(id) as
      WorkItemRow | undefined;
    return row && toItem(row);
  }

  slugExists(slug: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM work_items WHERE slug = ?`).get(slug));
  }

  listChildren(parentId: string): WorkItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM work_items WHERE parent_id = ? ORDER BY created_at`)
      .all(parentId) as WorkItemRow[];
    return rows.map(toItem);
  }

  list(limit = 200): WorkItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM work_items ORDER BY updated_at DESC LIMIT ?`)
      .all(limit) as WorkItemRow[];
    return rows.map(toItem);
  }

  /**
   * Deletes the item with its runs (and their events), documents, gates and verifications.
   * Follow-ups of the item are kept and unlinked from it.
   */
  delete(id: string): void {
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM runs WHERE work_item_id = ?`).run(id);
      this.db.prepare(`UPDATE work_items SET parent_id = NULL WHERE parent_id = ?`).run(id);
      this.db.prepare(`DELETE FROM work_items WHERE id = ?`).run(id);
    })();
  }

  /**
   * Forgets the results of `stages`: their documents and gate decisions, and the verification
   * attempts when the test stage is among them. Runs stay: they are history and cost.
   */
  discardStages(id: string, stages: readonly Stage[]): void {
    if (stages.length === 0) return;
    const list = stages.map(() => "?").join(", ");
    this.db.transaction(() => {
      this.db
        .prepare(`DELETE FROM artifacts WHERE work_item_id = ? AND stage IN (${list})`)
        .run(id, ...stages);
      this.db
        .prepare(`DELETE FROM gates WHERE work_item_id = ? AND stage IN (${list})`)
        .run(id, ...stages);
      if (stages.includes("test")) {
        this.db.prepare(`DELETE FROM verifications WHERE work_item_id = ?`).run(id);
      }
    })();
  }

  /** Repositories targeted by work items, with how often and when last. */
  repoUsage(): { path: string; workItems: number; lastUsedAt: string }[] {
    return this.db
      .prepare(
        `SELECT repo_path AS path, COUNT(*) AS workItems, MAX(created_at) AS lastUsedAt
         FROM work_items GROUP BY repo_path`,
      )
      .all() as { path: string; workItems: number; lastUsedAt: string }[];
  }

  update(id: string, patch: WorkItemPatch, updatedAt: string): WorkItem {
    const entries = Object.entries(patch).filter(([k]) => k in PATCH_COLUMNS) as [
      keyof WorkItemPatch,
      unknown,
    ][];
    const values: Record<string, unknown> = { id, updatedAt };
    for (const [key, value] of entries) {
      values[key] = key === "pendingQuestions" ? JSON.stringify(value) : value;
    }
    const sets = [
      ...entries.map(([key]) => `${PATCH_COLUMNS[key]} = @${key}`),
      "updated_at = @updatedAt",
    ].join(", ");
    this.db.prepare(`UPDATE work_items SET ${sets} WHERE id = @id`).run(values);
    return this.get(id)!;
  }

  addArtifact(a: Artifact): Artifact {
    this.db
      .prepare(
        `INSERT INTO artifacts (work_item_id, stage, version, path, content, commit_sha, run_id,
           verdict, created_at)
         VALUES (@workItemId, @stage, @version, @path, @content, @commitSha, @runId,
           @verdict, @createdAt)`,
      )
      .run(a);
    return a;
  }

  listArtifacts(workItemId: string): Artifact[] {
    const rows = this.db
      .prepare(`SELECT * FROM artifacts WHERE work_item_id = ? ORDER BY created_at, version`)
      .all(workItemId) as ArtifactRow[];
    return rows.map(toArtifact);
  }

  latestArtifact(workItemId: string, stage: Stage): Artifact | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM artifacts WHERE work_item_id = ? AND stage = ? ORDER BY version DESC LIMIT 1`,
      )
      .get(workItemId, stage) as ArtifactRow | undefined;
    return row && toArtifact(row);
  }

  addGate(g: GateDecision): GateDecision {
    this.db
      .prepare(
        `INSERT INTO gates (work_item_id, stage, artifact_version, decision, role, approver,
           comment, commit_sha, opened_at, decided_at)
         VALUES (@workItemId, @stage, @artifactVersion, @decision, @role, @approver,
           @comment, @commitSha, @openedAt, @decidedAt)`,
      )
      .run(g);
    return g;
  }

  listGates(workItemId: string): GateDecision[] {
    const rows = this.db
      .prepare(`SELECT * FROM gates WHERE work_item_id = ? ORDER BY id`)
      .all(workItemId) as GateRow[];
    return rows.map(toGate);
  }

  addVerification(v: Verification): Verification {
    this.db
      .prepare(
        `INSERT INTO verifications (work_item_id, attempt, command, exit_code, passed, output,
           duration_ms, created_at)
         VALUES (@workItemId, @attempt, @command, @exitCode, @passed, @output, @durationMs, @createdAt)`,
      )
      .run({ ...v, passed: v.passed ? 1 : 0 });
    return v;
  }

  listVerifications(workItemId?: string): Verification[] {
    const rows = (
      workItemId
        ? this.db
            .prepare(`SELECT * FROM verifications WHERE work_item_id = ? ORDER BY attempt`)
            .all(workItemId)
        : this.db.prepare(`SELECT * FROM verifications`).all()
    ) as {
      work_item_id: string;
      attempt: number;
      command: string;
      exit_code: number | null;
      passed: number;
      output: string;
      duration_ms: number;
      created_at: string;
    }[];
    return rows.map((r) => ({
      workItemId: r.work_item_id,
      attempt: r.attempt,
      command: r.command,
      exitCode: r.exit_code,
      passed: r.passed === 1,
      output: r.output,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
    }));
  }

  /** All gate decisions, for metrics. */
  listAllGates(): GateDecision[] {
    return (this.db.prepare(`SELECT * FROM gates ORDER BY id`).all() as GateRow[]).map(toGate);
  }
}
