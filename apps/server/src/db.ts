import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { AgentEvent, type Run, type Stage, type StoredEvent } from "@foundry/shared";

export type RunPatch = Partial<
  Omit<
    Run,
    "id" | "agent" | "prompt" | "cwd" | "createdAt" | "workItemId" | "stage" | "parentRunId"
  >
>;

export interface NewRun {
  id: string;
  agent: string;
  prompt: string;
  cwd: string;
  createdAt: string;
  workItemId?: string | null;
  stage?: Stage | null;
  parentRunId?: string | null;
}

export interface RunRepo {
  insertRun(run: NewRun): Run;
  getRun(id: string): Run | undefined;
  listRuns(limit?: number): Run[];
  listRunsForWorkItem(workItemId: string): Run[];
  updateRun(id: string, patch: RunPatch): void;
  addEvent(event: StoredEvent): StoredEvent;
  listEvents(runId: string): StoredEvent[];
  lastSeq(runId: string): number;
}

/** Migrations in order: index + 1 is the `user_version` reached. */
const MIGRATIONS = [
  `
  CREATE TABLE runs (
    id            TEXT PRIMARY KEY,
    agent         TEXT NOT NULL,
    prompt        TEXT NOT NULL,
    cwd           TEXT NOT NULL,
    status        TEXT NOT NULL,
    session_id    TEXT,
    model         TEXT,
    cost_usd      REAL,
    num_turns     INTEGER,
    input_tokens  INTEGER,
    output_tokens INTEGER,
    error         TEXT,
    created_at    TEXT NOT NULL,
    started_at    TEXT,
    ended_at      TEXT
  );
  CREATE INDEX runs_created_at ON runs (created_at DESC);
  CREATE TABLE events (
    run_id  TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    seq     INTEGER NOT NULL,
    ts      TEXT NOT NULL,
    kind    TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (run_id, seq)
  );
  `,
  // Phase 2: work items flowing through the playbook stages.
  `
  ALTER TABLE runs ADD COLUMN work_item_id TEXT;
  ALTER TABLE runs ADD COLUMN stage TEXT;
  ALTER TABLE runs ADD COLUMN parent_run_id TEXT;
  CREATE INDEX runs_work_item ON runs (work_item_id, created_at);
  CREATE TABLE work_items (
    id                TEXT PRIMARY KEY,
    slug              TEXT NOT NULL UNIQUE,
    title             TEXT NOT NULL,
    idea              TEXT NOT NULL,
    repo_path         TEXT NOT NULL,
    worktree_path     TEXT NOT NULL,
    branch            TEXT NOT NULL,
    stage             TEXT NOT NULL,
    status            TEXT NOT NULL,
    pending_questions TEXT NOT NULL DEFAULT '[]',
    error             TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    stage_entered_at  TEXT NOT NULL
  );
  CREATE TABLE artifacts (
    work_item_id TEXT NOT NULL REFERENCES work_items (id) ON DELETE CASCADE,
    stage        TEXT NOT NULL,
    version      INTEGER NOT NULL,
    path         TEXT NOT NULL,
    content      TEXT NOT NULL,
    commit_sha   TEXT NOT NULL,
    run_id       TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (work_item_id, stage, version)
  );
  CREATE TABLE gates (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    work_item_id     TEXT NOT NULL REFERENCES work_items (id) ON DELETE CASCADE,
    stage            TEXT NOT NULL,
    artifact_version INTEGER NOT NULL,
    decision         TEXT NOT NULL,
    role             TEXT NOT NULL,
    approver         TEXT NOT NULL,
    comment          TEXT,
    commit_sha       TEXT NOT NULL,
    opened_at        TEXT NOT NULL,
    decided_at       TEXT NOT NULL
  );
  `,
  // Phases 3–5: build/test/review stages, merge, follow-ups, verification runs.
  `
  ALTER TABLE work_items ADD COLUMN base_branch TEXT NOT NULL DEFAULT '';
  ALTER TABLE work_items ADD COLUMN base_sha TEXT NOT NULL DEFAULT '';
  ALTER TABLE work_items ADD COLUMN parent_id TEXT;
  ALTER TABLE work_items ADD COLUMN build_attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE work_items ADD COLUMN merged_sha TEXT;
  CREATE TABLE verifications (
    work_item_id TEXT NOT NULL REFERENCES work_items (id) ON DELETE CASCADE,
    attempt      INTEGER NOT NULL,
    command      TEXT NOT NULL,
    exit_code    INTEGER,
    passed       INTEGER NOT NULL,
    output       TEXT NOT NULL,
    duration_ms  INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (work_item_id, attempt)
  );
  `,
  // Pull request URL and the verifier / reviewer verdict of each artifact.
  `
  ALTER TABLE work_items ADD COLUMN pr_url TEXT;
  ALTER TABLE artifacts ADD COLUMN verdict TEXT NOT NULL DEFAULT 'none';
  `,
];

export function openDatabase(file: string): Database.Database {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const version = db.pragma("user_version", { simple: true }) as number;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
  return db;
}

interface RunRow {
  id: string;
  agent: string;
  prompt: string;
  cwd: string;
  status: Run["status"];
  session_id: string | null;
  model: string | null;
  cost_usd: number | null;
  num_turns: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  error: string | null;
  work_item_id: string | null;
  stage: Stage | null;
  parent_run_id: string | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
}

const toRun = (r: RunRow): Run => ({
  id: r.id,
  agent: r.agent,
  prompt: r.prompt,
  cwd: r.cwd,
  status: r.status,
  sessionId: r.session_id,
  model: r.model,
  costUsd: r.cost_usd,
  numTurns: r.num_turns,
  inputTokens: r.input_tokens,
  outputTokens: r.output_tokens,
  error: r.error,
  workItemId: r.work_item_id,
  stage: r.stage,
  parentRunId: r.parent_run_id,
  createdAt: r.created_at,
  startedAt: r.started_at,
  endedAt: r.ended_at,
});

/** Updatable fields → column. Also the whitelist that keeps column names out of user input. */
const PATCH_COLUMNS: Record<keyof RunPatch, string> = {
  status: "status",
  sessionId: "session_id",
  model: "model",
  costUsd: "cost_usd",
  numTurns: "num_turns",
  inputTokens: "input_tokens",
  outputTokens: "output_tokens",
  error: "error",
  startedAt: "started_at",
  endedAt: "ended_at",
};

export class SqliteRunRepo implements RunRepo {
  constructor(private readonly db: Database.Database) {}

  insertRun(run: NewRun): Run {
    this.db
      .prepare(
        `INSERT INTO runs (id, agent, prompt, cwd, status, created_at, work_item_id, stage, parent_run_id)
         VALUES (@id, @agent, @prompt, @cwd, 'queued', @createdAt, @workItemId, @stage, @parentRunId)`,
      )
      .run({
        workItemId: null,
        stage: null,
        parentRunId: null,
        ...run,
      });
    return this.getRun(run.id)!;
  }

  getRun(id: string): Run | undefined {
    const row = this.db.prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as RunRow | undefined;
    return row && toRun(row);
  }

  listRuns(limit = 200): Run[] {
    const rows = this.db
      .prepare(`SELECT * FROM runs ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as RunRow[];
    return rows.map(toRun);
  }

  listRunsForWorkItem(workItemId: string): Run[] {
    const rows = this.db
      .prepare(`SELECT * FROM runs WHERE work_item_id = ? ORDER BY created_at, rowid`)
      .all(workItemId) as RunRow[];
    return rows.map(toRun);
  }

  updateRun(id: string, patch: RunPatch): void {
    const entries = Object.entries(patch).filter(([key]) => key in PATCH_COLUMNS) as [
      keyof RunPatch,
      unknown,
    ][];
    if (entries.length === 0) return;
    const sets = entries.map(([key]) => `${PATCH_COLUMNS[key]} = @${key}`).join(", ");
    this.db
      .prepare(`UPDATE runs SET ${sets} WHERE id = @id`)
      .run({ ...Object.fromEntries(entries), id });
  }

  addEvent(event: StoredEvent): StoredEvent {
    this.db
      .prepare(`INSERT INTO events (run_id, seq, ts, kind, payload) VALUES (?, ?, ?, ?, ?)`)
      .run(event.runId, event.seq, event.ts, event.event.kind, JSON.stringify(event.event));
    return event;
  }

  listEvents(runId: string): StoredEvent[] {
    const rows = this.db
      .prepare(`SELECT run_id, seq, ts, payload FROM events WHERE run_id = ? ORDER BY seq`)
      .all(runId) as { run_id: string; seq: number; ts: string; payload: string }[];
    return rows.map((r) => ({
      runId: r.run_id,
      seq: r.seq,
      ts: r.ts,
      event: AgentEvent.parse(JSON.parse(r.payload)),
    }));
  }

  lastSeq(runId: string): number {
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE run_id = ?`)
      .get(runId) as { seq: number };
    return row.seq;
  }
}
