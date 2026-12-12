import { buildApp } from "./app.js";
import { EventBus } from "./bus.js";
import { config } from "./config.js";
import { openDatabase, SqliteRunRepo } from "./db.js";
import { loadAgents } from "./registry.js";
import { RunManager } from "./runner/runManager.js";
import { SdkExecutor } from "./runner/sdkExecutor.js";
import { WorkflowService } from "./workflow/service.js";
import { WorkItemStore } from "./workflow/store.js";

const db = openDatabase(config.dbFile);
const repo = new SqliteRunRepo(db);
const store = new WorkItemStore(db);
const bus = new EventBus();

const agents = () => {
  const { agents, errors } = loadAgents(config.agentsDir);
  for (const { file, error } of errors) console.warn(`[agents] ${file} skipped: ${error}`);
  return agents;
};

const log = (message: string, err?: unknown) => console.error(`[foundry] ${message}`, err ?? "");

const manager = new RunManager({
  repo,
  bus,
  executor: new SdkExecutor(),
  loadAgents: agents,
  maxConcurrent: config.maxConcurrent,
  log,
});

const workflow = new WorkflowService({
  store,
  runs: repo,
  manager,
  bus,
  worktreesDir: config.worktreesDir,
  projectsDir: config.projectsDir,
  log,
});

const interruptedRuns = manager.recoverInterrupted();
const interruptedItems = workflow.recoverInterrupted();
if (interruptedRuns.length || interruptedItems) {
  console.warn(
    `[foundry] marked ${interruptedRuns.length} interrupted runs and ${interruptedItems} work items as failed`,
  );
}

const app = await buildApp({
  repo,
  manager,
  bus,
  loadAgents: agents,
  workflow,
  store,
  logger: true,
});

const shutdown = async (signal: string) => {
  app.log.info(`${signal}: stopping active runs and closing`);
  manager.stopAll();
  await workflow.idle();
  await app.close();
  db.close();
  process.exit(0);
};
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: config.host, port: config.port });
app.log.info(
  `Agents loaded from ${config.agentsDir}: ${[...agents().keys()].join(", ") || "none"}`,
);
