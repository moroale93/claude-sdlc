import websocket from "@fastify/websocket";
import {
  AgentInfo,
  CreateRunRequest,
  CreateWorkItemRequest,
  GateRequest,
  IncidentRequest,
  ReplyRequest,
  RestartRequest,
  WorkItemReplyRequest,
} from "@foundry/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { EventBus } from "./bus.js";
import type { RunRepo } from "./db.js";
import type { LoadedAgent } from "./runner/executor.js";
import { BadRequestError, ConflictError, type RunManager } from "./runner/runManager.js";
import { computeMetrics } from "./workflow/metrics.js";
import { NotFoundError, type WorkflowService } from "./workflow/service.js";
import type { WorkItemStore } from "./workflow/store.js";

export interface AppDeps {
  repo: RunRepo;
  manager: RunManager;
  bus: EventBus;
  loadAgents: () => Map<string, LoadedAgent>;
  workflow: WorkflowService;
  store: WorkItemStore;
  logger?: boolean;
}

const toInfo = (a: LoadedAgent): AgentInfo => ({
  name: a.name,
  description: a.description,
  tools: a.tools,
  model: a.model,
  maxTurns: a.maxTurns,
  maxBudgetUsd: a.maxBudgetUsd,
  skills: a.skills,
});

type IdParams = { Params: { id: string } };

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  await app.register(websocket);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      return reply.status(400).send({ error: "Invalid request", issues: err.issues });
    }
    if (err instanceof BadRequestError) return reply.status(400).send({ error: err.message });
    if (err instanceof NotFoundError) return reply.status(404).send({ error: err.message });
    if (err instanceof ConflictError) return reply.status(409).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: "Internal error" });
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/agents", async () => [...deps.loadAgents().values()].map(toInfo));

  // ─── Ad-hoc runs ──────────────────────────────────────────────────────────

  app.get("/api/runs", async () => deps.repo.listRuns());

  app.post("/api/runs", async (req, reply) => {
    const body = CreateRunRequest.parse(req.body);
    return reply.status(201).send(deps.manager.create(body));
  });

  app.get<IdParams>("/api/runs/:id", async (req, reply) => {
    const run = deps.repo.getRun(req.params.id);
    if (!run) return reply.status(404).send({ error: "Run not found" });
    return { run, events: deps.repo.listEvents(run.id) };
  });

  app.post<IdParams>("/api/runs/:id/stop", async (req, reply) => {
    if (!deps.repo.getRun(req.params.id)) {
      return reply.status(404).send({ error: "Run not found" });
    }
    const stopped = deps.manager.stop(req.params.id);
    return reply.status(stopped ? 202 : 409).send({ stopped });
  });

  /** Follow-up message to an ad-hoc run: a new run resuming the same session. */
  app.post<IdParams>("/api/runs/:id/reply", async (req, reply) => {
    const { message } = ReplyRequest.parse(req.body);
    const run = deps.repo.getRun(req.params.id);
    if (!run) return reply.status(404).send({ error: "Run not found" });
    if (run.workItemId) {
      throw new ConflictError("This run belongs to a work item: reply from the work item");
    }
    if (deps.manager.isActive(run.id)) throw new ConflictError("The run is still in progress");
    if (!run.sessionId) throw new ConflictError("The run has no session to continue");
    const next = deps.manager.create(
      { agent: run.agent, prompt: message, cwd: run.cwd },
      { parentRunId: run.id, resume: run.sessionId },
    );
    return reply.status(201).send(next);
  });

  // ─── Work items (the SDLC pipeline) ───────────────────────────────────────

  app.get("/api/work-items", async () => deps.workflow.list());

  app.get("/api/repos", async () => deps.workflow.repos());

  app.post("/api/work-items", async (req, reply) => {
    const body = CreateWorkItemRequest.parse(req.body);
    return reply.status(201).send(await deps.workflow.create(body));
  });

  app.get<IdParams>("/api/work-items/:id", async (req) => deps.workflow.detail(req.params.id));

  app.delete<IdParams>("/api/work-items/:id", async (req, reply) => {
    await deps.workflow.delete(req.params.id);
    return reply.status(204).send();
  });

  app.get<IdParams>("/api/work-items/:id/diff", async (req) => deps.workflow.diff(req.params.id));

  app.post<IdParams>("/api/work-items/:id/gate", async (req) =>
    deps.workflow.gate(req.params.id, GateRequest.parse(req.body)),
  );

  app.post<IdParams>("/api/work-items/:id/reply", async (req) =>
    deps.workflow.reply(req.params.id, WorkItemReplyRequest.parse(req.body)),
  );

  app.post<IdParams>("/api/work-items/:id/restart", async (req) =>
    deps.workflow.restart(req.params.id, RestartRequest.parse(req.body)),
  );

  app.post<IdParams>("/api/work-items/:id/retry", async (req) =>
    deps.workflow.retry(req.params.id),
  );

  app.post<IdParams>("/api/work-items/:id/merge", async (req) =>
    deps.workflow.merge(req.params.id),
  );

  app.post<IdParams>("/api/work-items/:id/pull-request", async (req) =>
    deps.workflow.pullRequest(req.params.id),
  );

  app.post<IdParams>("/api/work-items/:id/incident", async (req, reply) => {
    const body = IncidentRequest.parse(req.body);
    return reply.status(201).send(await deps.workflow.incident(req.params.id, body));
  });

  app.get("/api/metrics", async () => computeMetrics(deps.store, deps.repo));

  // Live stream of runs, events and work items. History comes from the GET endpoints.
  app.get("/api/ws", { websocket: true }, (socket) => {
    const unsubscribe = deps.bus.subscribe((message) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    });
    socket.on("close", unsubscribe);
  });

  return app;
}
