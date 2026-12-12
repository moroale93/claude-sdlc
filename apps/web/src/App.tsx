import type { AgentInfo } from "@foundry/shared";
import { useEffect, useState } from "react";
import { api } from "./api";
import { NEEDS_HUMAN } from "./format";
import { MetricsView } from "./MetricsView";
import { RunForm } from "./RunForm";
import { RunList } from "./RunList";
import { RunView } from "./RunView";
import { useFoundry } from "./useFoundry";
import { WorkItemForm } from "./WorkItemForm";
import { WorkItemList } from "./WorkItemList";
import { WorkItemView } from "./WorkItemView";

type View =
  | { kind: "new-item" }
  | { kind: "item"; id: string }
  | { kind: "new-run" }
  | { kind: "run"; id: string }
  | { kind: "metrics" };

export function App() {
  const { runs, workItems, events, connected, epoch, loadRun } = useFoundry();
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: "new-item" });

  useEffect(() => {
    api
      .agents()
      .then((list) => {
        setAgents(list);
        setAgentsError(null);
      })
      .catch((err: Error) => setAgentsError(err.message));
  }, [epoch]);

  const runId = view.kind === "run" ? view.id : null;
  // History of the selected run; reloaded after a reconnection too.
  useEffect(() => {
    if (runId) loadRun(runId).catch(() => {});
  }, [runId, epoch, loadRun]);

  const adHocRuns = runs.filter((r) => !r.workItemId);
  const selectedRun = runId ? runs.find((r) => r.id === runId) : undefined;
  const selectedItem = view.kind === "item" ? workItems.find((i) => i.id === view.id) : undefined;
  const waiting = workItems.filter((i) => NEEDS_HUMAN.includes(i.status)).length;
  const selectItem = (id: string) => setView({ kind: "item", id });

  const navButton = (active: boolean) =>
    `w-full rounded-md px-3 py-2 text-sm font-medium transition ${
      active ? "bg-zinc-900 text-white" : "border border-zinc-300 text-zinc-700 hover:bg-zinc-50"
    }`;

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-zinc-200 bg-white px-4">
        <div className="flex items-center gap-2">
          <span className="grid size-6 place-items-center rounded bg-zinc-900 text-xs font-bold text-white">
            AF
          </span>
          <h1 className="text-sm font-semibold">Agent Foundry</h1>
          <span className="text-xs text-zinc-400">AI-native SDLC on Claude Code agents</span>
        </div>
        <div className="flex items-center gap-4 text-xs text-zinc-500">
          {waiting > 0 && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800">
              {waiting} waiting on you
            </span>
          )}
          <span className="flex items-center gap-2">
            <span
              className={`size-2 rounded-full ${connected ? "bg-emerald-500" : "bg-rose-500"}`}
            />
            {connected ? "Connected" : "Server unreachable, retrying…"}
          </span>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-r border-zinc-200 bg-white">
          <div className="grid grid-cols-2 gap-2 p-3">
            <button
              type="button"
              onClick={() => setView({ kind: "new-item" })}
              className={navButton(view.kind === "new-item")}
            >
              + Work item
            </button>
            <button
              type="button"
              onClick={() => setView({ kind: "metrics" })}
              className={navButton(view.kind === "metrics")}
            >
              Metrics
            </button>
          </div>

          <h3 className="px-4 pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
            Work items
          </h3>
          <WorkItemList
            items={workItems}
            selectedId={view.kind === "item" ? view.id : null}
            onSelect={selectItem}
          />

          <div className="mt-4 flex items-center px-4 pb-1">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
              Ad-hoc runs
            </h3>
            <button
              type="button"
              onClick={() => setView({ kind: "new-run" })}
              className={`ml-auto rounded px-2 py-0.5 text-xs ${
                view.kind === "new-run"
                  ? "bg-zinc-900 text-white"
                  : "text-zinc-600 hover:bg-zinc-100"
              }`}
            >
              + New run
            </button>
          </div>
          <RunList
            runs={adHocRuns}
            selectedId={runId}
            onSelect={(id) => setView({ kind: "run", id })}
          />
        </aside>

        <main className="min-w-0 flex-1 overflow-hidden">
          {view.kind === "new-item" && <WorkItemForm onCreated={selectItem} />}
          {view.kind === "metrics" && (
            <MetricsView
              refreshKey={`${epoch}:${workItems.map((i) => i.updatedAt).join()}`}
              onSelectItem={selectItem}
            />
          )}
          {view.kind === "new-run" && (
            <RunForm
              agents={agents}
              agentsError={agentsError}
              onCreated={(id) => setView({ kind: "run", id })}
            />
          )}
          {view.kind === "run" &&
            (selectedRun ? (
              <RunView
                key={selectedRun.id}
                run={selectedRun}
                events={events[selectedRun.id] ?? []}
                agent={agents.find((a) => a.name === selectedRun.agent)}
                onContinued={(id) => setView({ kind: "run", id })}
              />
            ) : (
              <p className="p-8 text-sm text-zinc-500">Loading…</p>
            ))}
          {view.kind === "item" &&
            (selectedItem ? (
              <WorkItemView
                key={selectedItem.id}
                item={selectedItem}
                runs={runs}
                events={events}
                agents={agents}
                epoch={epoch}
                loadRun={loadRun}
                onSelectItem={selectItem}
                onDeleted={() => setView({ kind: "new-item" })}
              />
            ) : (
              <p className="p-8 text-sm text-zinc-500">Loading…</p>
            ))}
        </main>
      </div>
    </div>
  );
}
