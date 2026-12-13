import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import type { AgentEvent } from "@foundry/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { EventBus } from "./bus.js";
import { openDatabase, SqliteRunRepo } from "./db.js";
import type { AgentExecutor, LoadedAgent } from "./runner/executor.js";
import { RunManager } from "./runner/runManager.js";
import { WorkflowService } from "./workflow/service.js";
import { WorkItemStore } from "./workflow/store.js";

const agent: LoadedAgent = {
  name: "tester",
  description: "agente di prova",
  tools: ["Read"],
  model: "sonnet",
  maxTurns: 5,
  maxBudgetUsd: 1,
  systemPrompt: "segreto interno",
  file: "/tmp/tester.md",
};

const doneExecutor: AgentExecutor = {
  async execute(_params, emit: (e: AgentEvent) => void) {
    emit({
      kind: "result",
      subtype: "success",
      isError: false,
      text: "ok",
      costUsd: 0.01,
      numTurns: 1,
      durationMs: 1,
      inputTokens: 1,
      outputTokens: 1,
      errors: [],
    });
  },
};

/**
 * Server reale su porta effimera invece di `app.inject()`: inject carica light-my-request,
 * che dipende da un pacchetto solo-ESM non caricabile con require() su Node < 22.12.
 */
describe("API HTTP", () => {
  let app: FastifyInstance;
  let manager: RunManager;
  let base: string;
  const cwd = fs.realpathSync(os.tmpdir());

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over arbitrary JSON
    return { status: res.status, json: (await res.json()) as any };
  };

  beforeEach(async () => {
    const db = openDatabase(":memory:");
    const repo = new SqliteRunRepo(db);
    const store = new WorkItemStore(db);
    const bus = new EventBus();
    const loadAgents = () => new Map([[agent.name, agent]]);
    manager = new RunManager({ repo, bus, executor: doneExecutor, loadAgents, maxConcurrent: 2 });
    const workflow = new WorkflowService({
      store,
      runs: repo,
      manager,
      bus,
      worktreesDir: fs.mkdtempSync(`${cwd}/foundry-wt-`),
      projectsDir: fs.mkdtempSync(`${cwd}/foundry-projects-`),
    });
    app = await buildApp({ repo, manager, bus, loadAgents, workflow, store });
    await app.listen({ host: "127.0.0.1", port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterEach(() => app.close());

  it("GET /api/agents espone i metadati ma non il prompt di sistema", async () => {
    const res = await call("GET", "/api/agents");
    expect(res.status).toBe(200);
    expect(res.json).toEqual([
      {
        name: "tester",
        description: "agente di prova",
        tools: ["Read"],
        model: "sonnet",
        maxTurns: 5,
        maxBudgetUsd: 1,
      },
    ]);
  });

  it("POST /api/runs valida il body", async () => {
    const res = await call("POST", "/api/runs", { agent: "tester" });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("Invalid request");
  });

  it("POST /api/runs rifiuta agente sconosciuto con 400", async () => {
    const res = await call("POST", "/api/runs", { agent: "nessuno", prompt: "x", cwd });
    expect(res.status).toBe(400);
    expect(res.json.error).toContain("Unknown agent");
  });

  it("crea un run, lo esegue e ne restituisce eventi e stato", async () => {
    const created = await call("POST", "/api/runs", { agent: "tester", prompt: "fai", cwd });
    expect(created.status).toBe(201);
    const { id } = created.json;
    await manager.idle();

    const detail = await call("GET", `/api/runs/${id}`);
    expect(detail.json.run).toMatchObject({ id, status: "succeeded", costUsd: 0.01 });
    expect(detail.json.events).toHaveLength(1);

    const list = await call("GET", "/api/runs");
    expect(list.json.map((r: { id: string }) => r.id)).toEqual([id]);

    const stop = await call("POST", `/api/runs/${id}/stop`);
    expect(stop.status).toBe(409);
  });

  it("404 per run inesistenti", async () => {
    expect((await call("GET", "/api/runs/x")).status).toBe(404);
    expect((await call("POST", "/api/runs/x/stop")).status).toBe(404);
    expect((await call("POST", "/api/runs/x/reply", { message: "hi" })).status).toBe(404);
  });

  it("continues an ad-hoc run's session with a reply", async () => {
    const created = await call("POST", "/api/runs", { agent: "tester", prompt: "go", cwd });
    await manager.idle();
    // doneExecutor emits no init event, so there is no session to continue.
    const res = await call("POST", `/api/runs/${created.json.id}/reply`, { message: "more" });
    expect(res.status).toBe(409);
    expect(res.json.error).toContain("no session");
  });

  it("work item routes: validation, 404 and repo checks", async () => {
    expect((await call("GET", "/api/work-items")).json).toEqual([]);
    expect((await call("POST", "/api/work-items", { repo: "x" })).status).toBe(400);
    const notRepo = await call("POST", "/api/work-items", { idea: "x", repo: "/does/not/exist" });
    expect(notRepo.status).toBe(400);
    expect(notRepo.json.error).toContain("does not exist");
    expect((await call("GET", "/api/work-items/nope")).status).toBe(404);
    expect((await call("DELETE", "/api/work-items/nope")).status).toBe(404);
    const restart = (stage: string) => call("POST", "/api/work-items/nope/restart", { stage });
    expect((await restart("done")).status).toBe(400);
    expect((await restart("spec")).status).toBe(404);
    const repos = await call("GET", "/api/repos");
    expect(repos.status).toBe(200);
    expect(repos.json.repos).toEqual([]);
    expect((await call("POST", "/api/work-items/nope/gate", { decision: "accept" })).status).toBe(
      404,
    );
    const bad = await call("POST", "/api/work-items/nope/gate", { decision: "maybe" });
    expect(bad.status).toBe(400);
  });

  it("GET /api/metrics on an empty database", async () => {
    const res = await call("GET", "/api/metrics");
    expect(res.status).toBe(200);
    expect(res.json.workItems.total).toBe(0);
    expect(res.json.stages.map((s: { stage: string }) => s.stage)).toEqual([
      "intent",
      "spec",
      "architecture",
      "plan",
      "build",
      "test",
      "review",
    ]);
  });
});
