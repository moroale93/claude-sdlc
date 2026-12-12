import fs from "node:fs";
import os from "node:os";
import type { AgentEvent, WsMessage } from "@foundry/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "../bus.js";
import { openDatabase, SqliteRunRepo } from "../db.js";
import type { AgentExecutor, ExecuteParams, LoadedAgent } from "./executor.js";
import { BadRequestError, RunManager } from "./runManager.js";

const agent: LoadedAgent = {
  name: "tester",
  description: "agente di prova",
  tools: ["Read"],
  maxTurns: 5,
  maxBudgetUsd: 1,
  systemPrompt: "prova",
  file: "/tmp/tester.md",
};

const result = (over: Partial<Extract<AgentEvent, { kind: "result" }>> = {}): AgentEvent => ({
  kind: "result",
  subtype: "success",
  isError: false,
  text: "fatto",
  costUsd: 0.05,
  numTurns: 2,
  durationMs: 100,
  inputTokens: 10,
  outputTokens: 20,
  errors: [],
  ...over,
});

type Script = (params: ExecuteParams, emit: (e: AgentEvent) => void) => Promise<void>;

/** Executor finto: ogni run esegue lo script registrato per il suo prompt. */
class FakeExecutor implements AgentExecutor {
  calls: string[] = [];
  constructor(private readonly scripts: Record<string, Script>) {}
  async execute(params: ExecuteParams, emit: (e: AgentEvent) => void) {
    this.calls.push(params.prompt);
    await this.scripts[params.prompt]!(params, emit);
  }
}

const untilAborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));

describe("RunManager", () => {
  let repo: SqliteRunRepo;
  let bus: EventBus;
  let messages: WsMessage[];
  const cwd = fs.realpathSync(os.tmpdir());

  beforeEach(() => {
    repo = new SqliteRunRepo(openDatabase(":memory:"));
    bus = new EventBus();
    messages = [];
    bus.subscribe((m) => messages.push(m));
  });

  const manager = (executor: AgentExecutor, maxConcurrent = 3) =>
    new RunManager({
      repo,
      bus,
      executor,
      maxConcurrent,
      loadAgents: () => new Map([[agent.name, agent]]),
    });

  it("esegue un run fino al successo salvando eventi, costo e sessione", async () => {
    const m = manager(
      new FakeExecutor({
        ok: async (_p, emit) => {
          emit({ kind: "init", sessionId: "s1", model: "opus", tools: ["Read"], cwd });
          emit({ kind: "text", text: "ciao", parentToolUseId: null });
          emit(result());
        },
      }),
    );
    const run = m.create({ agent: "tester", prompt: "ok", cwd });
    await m.idle();

    const saved = repo.getRun(run.id)!;
    expect(saved).toMatchObject({
      status: "succeeded",
      sessionId: "s1",
      model: "opus",
      costUsd: 0.05,
      numTurns: 2,
      inputTokens: 10,
      outputTokens: 20,
      error: null,
    });
    expect(saved.startedAt).not.toBeNull();
    expect(saved.endedAt).not.toBeNull();
    expect(repo.listEvents(run.id).map((e) => [e.seq, e.event.kind])).toEqual([
      [1, "init"],
      [2, "text"],
      [3, "result"],
    ]);
    const statuses = messages.flatMap((msg) => (msg.type === "run" ? [msg.run.status] : []));
    expect(statuses[0]).toBe("queued");
    expect(statuses).toContain("running");
    expect(statuses.at(-1)).toBe("succeeded");
  });

  it("segna failed un risultato di errore, con il motivo", async () => {
    const m = manager(
      new FakeExecutor({
        budget: async (_p, emit) =>
          emit(result({ subtype: "error_max_budget_usd", isError: true, text: null, errors: [] })),
      }),
    );
    const run = m.create({ agent: "tester", prompt: "budget", cwd });
    await m.idle();
    expect(repo.getRun(run.id)).toMatchObject({ status: "failed", error: "error_max_budget_usd" });
  });

  it("segna failed un'eccezione dell'executor e registra un evento error", async () => {
    const m = manager(
      new FakeExecutor({
        boom: async () => {
          throw new Error("CLI non trovata");
        },
      }),
    );
    const run = m.create({ agent: "tester", prompt: "boom", cwd });
    await m.idle();
    expect(repo.getRun(run.id)).toMatchObject({ status: "failed", error: "CLI non trovata" });
    expect(repo.listEvents(run.id).at(-1)?.event).toEqual({
      kind: "error",
      message: "CLI non trovata",
    });
  });

  it("segna failed un run terminato senza evento result", async () => {
    const m = manager(new FakeExecutor({ muto: async () => {} }));
    const run = m.create({ agent: "tester", prompt: "muto", cwd });
    await m.idle();
    expect(repo.getRun(run.id)?.status).toBe("failed");
  });

  it("ferma un run in esecuzione", async () => {
    const m = manager(new FakeExecutor({ lungo: async ({ signal }) => untilAborted(signal) }));
    const run = m.create({ agent: "tester", prompt: "lungo", cwd });
    await Promise.resolve();
    expect(repo.getRun(run.id)?.status).toBe("running");
    expect(m.stop(run.id)).toBe(true);
    await m.idle();
    expect(repo.getRun(run.id)?.status).toBe("stopped");
    expect(m.stop(run.id)).toBe(false);
  });

  it("rispetta il limite di concorrenza e permette di fermare un run in coda", async () => {
    const executor = new FakeExecutor({
      primo: async ({ signal }) => untilAborted(signal),
      secondo: async (_p, emit) => emit(result()),
      terzo: async (_p, emit) => emit(result()),
    });
    const m = manager(executor, 1);
    const primo = m.create({ agent: "tester", prompt: "primo", cwd });
    const secondo = m.create({ agent: "tester", prompt: "secondo", cwd });
    const terzo = m.create({ agent: "tester", prompt: "terzo", cwd });

    expect(repo.getRun(secondo.id)?.status).toBe("queued");
    expect(m.stop(terzo.id)).toBe(true);
    expect(repo.getRun(terzo.id)?.status).toBe("stopped");

    m.stop(primo.id);
    await m.idle();
    expect(executor.calls).toEqual(["primo", "secondo"]);
    expect(repo.getRun(secondo.id)?.status).toBe("succeeded");
  });

  it("rifiuta agenti sconosciuti e cartelle inesistenti", () => {
    const m = manager(new FakeExecutor({}));
    expect(() => m.create({ agent: "nessuno", prompt: "x", cwd })).toThrow(BadRequestError);
    expect(() => m.create({ agent: "tester", prompt: "x", cwd: "/non/esiste" })).toThrow(
      BadRequestError,
    );
  });

  it("all'avvio segna failed i run rimasti aperti", () => {
    repo.insertRun({
      id: "r1",
      agent: "tester",
      prompt: "x",
      cwd,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    repo.updateRun("r1", { status: "running" });
    expect(manager(new FakeExecutor({})).recoverInterrupted()).toHaveLength(1);
    expect(repo.getRun("r1")).toMatchObject({
      status: "failed",
      error: "Interrupted by a server restart",
    });
  });
});
