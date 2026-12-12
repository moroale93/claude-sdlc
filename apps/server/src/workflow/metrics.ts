import { Stage, type Metrics, type Run, type StageMetrics } from "@foundry/shared";
import type { RunRepo } from "../db.js";
import type { WorkItemStore } from "./store.js";

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const ms = (from: string, to: string) => Date.parse(to) - Date.parse(from);
const runMs = (r: Run) => (r.startedAt && r.endedAt ? ms(r.startedAt, r.endedAt) : 0);

/**
 * Delivery metrics over every work item: where the money and the waiting go, and how often
 * humans send work back. Computed on demand; the data set of a local tool stays small.
 */
export function computeMetrics(store: WorkItemStore, runs: RunRepo): Metrics {
  const items = store.list(100_000);
  const allRuns = runs.listRuns(1_000_000);
  const gates = store.listAllGates();
  const verifications = store.listVerifications();

  const byStatus: Record<string, number> = {};
  for (const item of items) byStatus[item.status] = (byStatus[item.status] ?? 0) + 1;

  const costByItem = new Map<string, number>();
  for (const r of allRuns) {
    if (r.workItemId)
      costByItem.set(r.workItemId, (costByItem.get(r.workItemId) ?? 0) + (r.costUsd ?? 0));
  }

  const stages: StageMetrics[] = Stage.options
    .filter((s) => s !== "done")
    .map((stage) => {
      const stageRuns = allRuns.filter((r) => r.stage === stage);
      const stageGates = gates.filter((g) => g.stage === stage);
      // First decision on each item's v1 draft: accepted straight away or not.
      const firstDecisions = new Map<string, string>();
      for (const g of stageGates) {
        if (g.artifactVersion === 1 && !firstDecisions.has(g.workItemId)) {
          firstDecisions.set(g.workItemId, g.decision);
        }
      }
      const firsts = [...firstDecisions.values()];
      return {
        stage,
        runs: stageRuns.length,
        costUsd: stageRuns.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
        agentMs: stageRuns.reduce((sum, r) => sum + runMs(r), 0),
        gates: stageGates.length,
        accepted: stageGates.filter((g) => g.decision === "accept").length,
        changesRequested: stageGates.filter((g) => g.decision === "changes").length,
        rejected: stageGates.filter((g) => g.decision === "reject").length,
        medianGateWaitMs: median(stageGates.map((g) => ms(g.openedAt, g.decidedAt))),
        firstPassRate: firsts.length
          ? firsts.filter((d) => d === "accept").length / firsts.length
          : null,
      };
    });

  // Cycle time: idea submitted → code owner approval (the review gate's accept).
  const cycleTimes = items.flatMap((item) => {
    const approval = gates.find(
      (g) => g.workItemId === item.id && g.stage === "review" && g.decision === "accept",
    );
    return approval ? [ms(item.createdAt, approval.decidedAt)] : [];
  });

  return {
    workItems: {
      total: items.length,
      byStatus,
      inProgress: items.filter((i) =>
        ["drafting", "needs_input", "awaiting_approval"].includes(i.status),
      ).length,
    },
    totals: {
      costUsd: allRuns.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
      runs: allRuns.length,
      failedRuns: allRuns.filter((r) => r.status === "failed").length,
      inputTokens: allRuns.reduce((sum, r) => sum + (r.inputTokens ?? 0), 0),
      outputTokens: allRuns.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0),
    },
    medianCycleTimeMs: median(cycleTimes),
    verificationPassRate: verifications.length
      ? verifications.filter((v) => v.passed).length / verifications.length
      : null,
    stages,
    costByWorkItem: items
      .map((i) => ({
        id: i.id,
        title: i.title,
        status: i.status,
        costUsd: costByItem.get(i.id) ?? 0,
      }))
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 20),
  };
}
