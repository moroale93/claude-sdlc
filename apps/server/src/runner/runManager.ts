import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { AgentEvent, CreateRunRequest, Run, Stage } from "@foundry/shared";
import type { EventBus } from "../bus.js";
import type { RunRepo } from "../db.js";
import type { AgentExecutor, LoadedAgent } from "./executor.js";

/** Error caused by the client's request (→ HTTP 400). */
export class BadRequestError extends Error {}
/** Request conflicts with the current state (→ HTTP 409). */
export class ConflictError extends Error {}

export type ResultEvent = Extract<AgentEvent, { kind: "result" }>;

/** Called once per run when it reaches a terminal status. */
export type RunFinishedListener = (
  run: Run,
  result: ResultEvent | undefined,
) => void | Promise<void>;

export interface RunOptions {
  workItemId?: string;
  stage?: Stage;
  /** Previous run whose session this run continues. */
  parentRunId?: string;
  resume?: string;
  outputSchema?: Record<string, unknown>;
}

export interface RunManagerDeps {
  repo: RunRepo;
  executor: AgentExecutor;
  bus: EventBus;
  loadAgents: () => Map<string, LoadedAgent>;
  maxConcurrent: number;
  log?: (message: string, err?: unknown) => void;
}

const now = () => new Date().toISOString();

/** Creates, queues, runs and stops agent runs, persisting status and events. */
export class RunManager {
  private readonly active = new Map<string, AbortController>();
  private readonly queue: string[] = [];
  private readonly running = new Set<Promise<void>>();
  /** Execution-only options (not persisted: a restart fails queued runs anyway). */
  private readonly options = new Map<string, Pick<RunOptions, "resume" | "outputSchema">>();
  private readonly listeners: RunFinishedListener[] = [];

  constructor(private readonly deps: RunManagerDeps) {}

  onFinished(listener: RunFinishedListener): void {
    this.listeners.push(listener);
  }

  /** At startup: runs left open by a previous process cannot resume. */
  recoverInterrupted(): Run[] {
    const interrupted: Run[] = [];
    for (const run of this.deps.repo.listRuns(10_000)) {
      if (run.status === "running" || run.status === "queued") {
        this.deps.repo.updateRun(run.id, {
          status: "failed",
          error: "Interrupted by a server restart",
          endedAt: now(),
        });
        interrupted.push(this.deps.repo.getRun(run.id)!);
      }
    }
    return interrupted;
  }

  create(req: CreateRunRequest, opts: RunOptions = {}): Run {
    const agent = this.deps.loadAgents().get(req.agent);
    if (!agent) throw new BadRequestError(`Unknown agent: ${req.agent}`);

    let cwd: string;
    try {
      cwd = fs.realpathSync(req.cwd);
    } catch {
      throw new BadRequestError(`Folder does not exist: ${req.cwd}`);
    }
    if (!fs.statSync(cwd).isDirectory()) throw new BadRequestError(`Not a folder: ${cwd}`);

    const run = this.deps.repo.insertRun({
      id: randomUUID(),
      agent: agent.name,
      prompt: req.prompt,
      cwd,
      createdAt: now(),
      workItemId: opts.workItemId ?? null,
      stage: opts.stage ?? null,
      parentRunId: opts.parentRunId ?? null,
    });
    this.options.set(run.id, { resume: opts.resume, outputSchema: opts.outputSchema });
    this.publishRun(run.id);
    this.queue.push(run.id);
    this.schedule();
    return this.deps.repo.getRun(run.id) ?? run;
  }

  /** Stops a queued or running run. Returns false if it was not active. */
  stop(id: string): boolean {
    const queued = this.queue.indexOf(id);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      this.options.delete(id);
      this.deps.repo.updateRun(id, { status: "stopped", endedAt: now() });
      this.publishRun(id);
      this.track(this.notify(id, undefined));
      return true;
    }
    const controller = this.active.get(id);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  isActive(id: string): boolean {
    return this.active.has(id) || this.queue.includes(id);
  }

  stopAll(): void {
    for (const id of [...this.queue]) this.stop(id);
    for (const controller of this.active.values()) controller.abort();
  }

  /** Waits for every run in progress, and the follow-ups they trigger (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }

  private track(task: Promise<void>): void {
    const tracked = task.finally(() => this.running.delete(tracked));
    this.running.add(tracked);
  }

  private schedule(): void {
    while (this.active.size < this.deps.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift()!;
      const controller = new AbortController();
      this.active.set(id, controller);
      this.track(
        this.execute(id, controller).then(
          (result) => {
            this.active.delete(id);
            this.schedule();
            return this.notify(id, result);
          },
          (err) => {
            this.active.delete(id);
            this.schedule();
            this.deps.log?.(`run ${id} crashed`, err);
          },
        ),
      );
    }
  }

  private async notify(id: string, result: ResultEvent | undefined): Promise<void> {
    const run = this.deps.repo.getRun(id);
    if (!run) return;
    for (const listener of this.listeners) {
      try {
        await listener(run, result);
      } catch (err) {
        this.deps.log?.(`run-finished listener failed for ${id}`, err);
      }
    }
  }

  private async execute(id: string, controller: AbortController): Promise<ResultEvent | undefined> {
    const { repo, executor } = this.deps;
    const run = repo.getRun(id);
    const agent = run && this.deps.loadAgents().get(run.agent);
    const opts = this.options.get(id) ?? {};
    this.options.delete(id);
    if (!run || !agent) {
      repo.updateRun(id, { status: "failed", error: "Agent no longer available", endedAt: now() });
      this.publishRun(id);
      return undefined;
    }

    repo.updateRun(id, { status: "running", startedAt: now() });
    this.publishRun(id);

    let seq = repo.lastSeq(id);
    let result: ResultEvent | undefined;
    const emit = (event: AgentEvent) => {
      const stored = repo.addEvent({ runId: id, seq: ++seq, ts: now(), event });
      this.deps.bus.publish({ type: "event", event: stored });
      if (event.kind === "init") {
        repo.updateRun(id, { sessionId: event.sessionId, model: event.model });
        this.publishRun(id);
      } else if (event.kind === "result") {
        result = event;
      }
    };

    try {
      await executor.execute(
        {
          agent,
          prompt: run.prompt,
          cwd: run.cwd,
          signal: controller.signal,
          resume: opts.resume,
          outputSchema: opts.outputSchema,
        },
        emit,
      );
      if (controller.signal.aborted) {
        repo.updateRun(id, { status: "stopped" });
      } else if (!result) {
        repo.updateRun(id, { status: "failed", error: "The agent ended without a result" });
      } else {
        repo.updateRun(id, {
          status: result.isError ? "failed" : "succeeded",
          error: result.isError ? result.errors.join("\n") || result.subtype : null,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) {
        repo.updateRun(id, { status: "stopped" });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        emit({ kind: "error", message });
        repo.updateRun(id, { status: "failed", error: message });
      }
    }

    repo.updateRun(id, {
      endedAt: now(),
      ...(result && {
        costUsd: result.costUsd,
        numTurns: result.numTurns,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
      }),
    });
    this.publishRun(id);
    return result;
  }

  private publishRun(id: string): void {
    const run = this.deps.repo.getRun(id);
    if (run) this.deps.bus.publish({ type: "run", run });
  }
}
