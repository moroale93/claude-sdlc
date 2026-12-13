import type {
  AgentInfo,
  CreateRunRequest,
  CreateWorkItemRequest,
  GateRequest,
  IncidentRequest,
  Metrics,
  RepoList,
  RestartRequest,
  Run,
  StoredEvent,
  WorkItem,
  WorkItemDetail,
  WorkItemDiff,
  WorkItemReplyRequest,
} from "@foundry/shared";

async function parse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

const post = (url: string, body?: unknown) =>
  fetch(url, {
    method: "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const get = <T>(url: string) => fetch(url).then(parse<T>);

/** For responses without a body (204). */
async function ok(res: Response): Promise<void> {
  if (!res.ok) await parse<never>(res);
}
const item = (id: string) => `/api/work-items/${encodeURIComponent(id)}`;

export const api = {
  agents: () => get<AgentInfo[]>("/api/agents"),
  runs: () => get<Run[]>("/api/runs"),
  run: (id: string) => get<{ run: Run; events: StoredEvent[] }>(`/api/runs/${id}`),
  createRun: (req: CreateRunRequest) => post("/api/runs", req).then(parse<Run>),
  stopRun: (id: string) => post(`/api/runs/${id}/stop`).then(parse<{ stopped: boolean }>),
  replyRun: (id: string, message: string) =>
    post(`/api/runs/${id}/reply`, { message }).then(parse<Run>),

  workItems: () => get<WorkItem[]>("/api/work-items"),
  workItem: (id: string) => get<WorkItemDetail>(item(id)),
  deleteWorkItem: (id: string) => fetch(item(id), { method: "DELETE" }).then(ok),
  repos: () => get<RepoList>("/api/repos"),
  diff: (id: string) => get<WorkItemDiff>(`${item(id)}/diff`),
  createWorkItem: (req: CreateWorkItemRequest) =>
    post("/api/work-items", req).then(parse<WorkItem>),
  gate: (id: string, req: GateRequest) => post(`${item(id)}/gate`, req).then(parse<WorkItem>),
  reply: (id: string, req: WorkItemReplyRequest) =>
    post(`${item(id)}/reply`, req).then(parse<WorkItem>),
  retry: (id: string) => post(`${item(id)}/retry`).then(parse<WorkItem>),
  restart: (id: string, req: RestartRequest) =>
    post(`${item(id)}/restart`, req).then(parse<WorkItem>),
  merge: (id: string) => post(`${item(id)}/merge`).then(parse<WorkItem>),
  pullRequest: (id: string) => post(`${item(id)}/pull-request`).then(parse<WorkItem>),
  incident: (id: string, req: IncidentRequest) =>
    post(`${item(id)}/incident`, req).then(parse<WorkItem>),

  metrics: () => get<Metrics>("/api/metrics"),
};
