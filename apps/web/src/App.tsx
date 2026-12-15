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

  const navItem = (active: boolean) =>
    `flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
      active ? "bg-white/10 text-white" : "text-slate-400 hover:bg-white/5 hover:text-slate-100"
    }`;

  return (
    <div className="flex h-full">
      <aside className="flex w-72 shrink-0 flex-col bg-slate-950 text-slate-300">
        <div className="flex items-center gap-3 px-5 pt-5 pb-4">
          <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-brand-400 via-brand-600 to-fuchsia-600 text-sm font-bold text-white shadow-lg shadow-brand-900/40">
            AF
          </span>
          <div className="leading-tight">
            <h1 className="text-[15px] font-semibold tracking-tight text-white">Agent Foundry</h1>
            <p className="text-xs text-slate-500">AI-native SDLC</p>
          </div>
        </div>

        <div className="space-y-1 px-3">
          <button
            type="button"
            onClick={() => setView({ kind: "new-item" })}
            className={`mb-2 flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold transition ${
              view.kind === "new-item"
                ? "bg-white text-slate-900"
                : "bg-brand-600 text-white shadow-lg shadow-brand-950/40 hover:bg-brand-500"
            }`}
          >
            <span className="text-base leading-none">+</span> New work item
          </button>
          <button
            type="button"
            onClick={() => setView({ kind: "metrics" })}
            className={navItem(view.kind === "metrics")}
          >
            <svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden>
              <path d="M2 13h12v1.5H2zM3 8h2.5v4H3zm3.75-4h2.5v8h-2.5zM10.5 6H13v6h-2.5z" />
            </svg>
            Metrics
          </button>
        </div>

        <nav className="mt-5 min-h-0 flex-1 overflow-y-auto px-3 pb-4 [scrollbar-color:rgb(71_85_105)_transparent]">
          <div className="mb-1.5 flex items-center px-3">
            <h3 className="text-[11px] font-semibold tracking-[0.08em] text-slate-500 uppercase">
              Work items
            </h3>
            {waiting > 0 && (
              <span
                className="ml-auto rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300"
                title="Items waiting for a human decision"
              >
                {waiting} waiting on you
              </span>
            )}
          </div>
          <WorkItemList
            items={workItems}
            selectedId={view.kind === "item" ? view.id : null}
            onSelect={selectItem}
          />

          <div className="mt-6 mb-1.5 flex items-center px-3">
            <h3 className="text-[11px] font-semibold tracking-[0.08em] text-slate-500 uppercase">
              Ad-hoc runs
            </h3>
            <button
              type="button"
              onClick={() => setView({ kind: "new-run" })}
              className={`ml-auto rounded-md px-2 py-0.5 text-xs font-medium transition ${
                view.kind === "new-run"
                  ? "bg-white/10 text-white"
                  : "text-slate-400 hover:bg-white/5 hover:text-white"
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
        </nav>

        <div className="flex items-center gap-2 border-t border-white/5 px-5 py-3 text-xs text-slate-500">
          <span
            className={`size-2 rounded-full ${
              connected ? "bg-emerald-400 text-emerald-400/40 pulse-ring" : "bg-rose-500"
            }`}
          />
          {connected ? "Connected to the local server" : "Server unreachable, retrying…"}
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1">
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
              <p className="p-10 text-sm text-slate-500">Loading…</p>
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
              <p className="p-10 text-sm text-slate-500">Loading…</p>
            ))}
        </main>
      </div>
    </div>
  );
}
