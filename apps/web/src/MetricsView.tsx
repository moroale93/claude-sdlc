import type { Metrics } from "@foundry/shared";
import { useEffect, useState } from "react";
import { api } from "./api";
import {
  errorText,
  formatCost,
  formatDuration,
  formatTokens,
  ITEM_STATUS_LABEL,
  ITEM_STATUS_STYLE,
  stageLabel,
} from "./format";

const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const dur = (v: number | null) => (v == null ? "—" : formatDuration(v));

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-zinc-200">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-zinc-900">{value}</div>
      {hint && <div className="mt-1 text-xs text-zinc-400">{hint}</div>}
    </div>
  );
}

/** A thin horizontal bar, scaled to the largest value in its column. */
function Bar({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? Math.max(2, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 w-full rounded-full bg-zinc-100">
      <div className="h-1.5 rounded-full bg-zinc-700" style={{ width: `${width}%` }} />
    </div>
  );
}

export function MetricsView({
  refreshKey,
  onSelectItem,
}: {
  refreshKey: string;
  onSelectItem: (id: string) => void;
}) {
  const [m, setM] = useState<Metrics | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .metrics()
      .then((data) => {
        setM(data);
        setError(null);
      })
      .catch((err) => setError(errorText(err)));
  }, [refreshKey]);

  if (error) return <p className="p-8 text-sm text-rose-700">{error}</p>;
  if (!m) return <p className="p-8 text-sm text-zinc-500">Loading…</p>;

  const maxCost = Math.max(...m.stages.map((s) => s.costUsd));
  const maxWait = Math.max(...m.stages.map((s) => s.medianGateWaitMs ?? 0));

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-6 p-8">
        <div>
          <h2 className="text-lg font-semibold">Delivery metrics</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Where the time and money go across the pipeline, and how often humans send work back.
            Gate wait is the time a committed draft waited for a decision.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile
            label="Work items"
            value={String(m.workItems.total)}
            hint={`${m.workItems.inProgress} in progress`}
          />
          <Tile
            label="Agent spend"
            value={formatCost(m.totals.costUsd)}
            hint={`${m.totals.runs} runs · ${m.totals.failedRuns} failed`}
          />
          <Tile
            label="Median cycle time"
            value={dur(m.medianCycleTimeMs)}
            hint="request → code-owner approval"
          />
          <Tile
            label="Verification pass rate"
            value={pct(m.verificationPassRate)}
            hint={`${formatTokens(m.totals.inputTokens)} in / ${formatTokens(m.totals.outputTokens)} out tokens`}
          />
        </div>

        <div className="flex flex-wrap gap-2">
          {Object.entries(m.workItems.byStatus).map(([status, count]) => (
            <span
              key={status}
              className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${
                ITEM_STATUS_STYLE[status as keyof typeof ITEM_STATUS_STYLE]?.badge ?? ""
              }`}
            >
              {ITEM_STATUS_LABEL[status as keyof typeof ITEM_STATUS_LABEL] ?? status}: {count}
            </span>
          ))}
        </div>

        <section className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-zinc-200">
          <table className="w-full text-sm">
            <thead className="border-b border-zinc-200 text-left text-xs text-zinc-500">
              <tr>
                <th className="px-4 py-2 font-medium">Stage</th>
                <th className="px-4 py-2 font-medium">Runs</th>
                <th className="w-40 px-4 py-2 font-medium">Agent cost</th>
                <th className="px-4 py-2 font-medium">Agent time</th>
                <th className="px-4 py-2 font-medium">Decisions</th>
                <th className="px-4 py-2 font-medium">First-pass accept</th>
                <th className="w-40 px-4 py-2 font-medium">Median gate wait</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {m.stages.map((s) => (
                <tr key={s.stage}>
                  <td className="px-4 py-2 font-medium">{stageLabel(s.stage)}</td>
                  <td className="px-4 py-2 tabular-nums">{s.runs}</td>
                  <td className="px-4 py-2">
                    <div className="tabular-nums">{formatCost(s.costUsd)}</div>
                    <Bar value={s.costUsd} max={maxCost} />
                  </td>
                  <td className="px-4 py-2 tabular-nums">
                    {s.agentMs ? formatDuration(s.agentMs) : "—"}
                  </td>
                  <td className="px-4 py-2 text-xs tabular-nums">
                    {s.gates === 0 ? (
                      <span className="text-zinc-400">{s.stage === "build" ? "no gate" : "—"}</span>
                    ) : (
                      <>
                        <span className="text-emerald-700">{s.accepted} ✓</span>{" "}
                        <span className="text-amber-700">{s.changesRequested} ↺</span>{" "}
                        <span className="text-zinc-500">{s.rejected} ✕</span>
                      </>
                    )}
                  </td>
                  <td className="px-4 py-2 tabular-nums">{pct(s.firstPassRate)}</td>
                  <td className="px-4 py-2">
                    <div className="tabular-nums">{dur(s.medianGateWaitMs)}</div>
                    {s.medianGateWaitMs != null && <Bar value={s.medianGateWaitMs} max={maxWait} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">Cost by work item</h3>
          {m.costByWorkItem.length === 0 ? (
            <p className="text-sm text-zinc-400">No work items yet.</p>
          ) : (
            <ul className="divide-y divide-zinc-100 rounded-lg bg-white shadow-sm ring-1 ring-zinc-200">
              {m.costByWorkItem.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => onSelectItem(w.id)}
                    className="flex w-full items-center gap-3 px-4 py-2 text-left text-sm hover:bg-zinc-50"
                  >
                    <span className={`size-2 rounded-full ${ITEM_STATUS_STYLE[w.status].dot}`} />
                    <span className="min-w-0 flex-1 truncate">{w.title}</span>
                    <span className="text-xs text-zinc-500">{ITEM_STATUS_LABEL[w.status]}</span>
                    <span className="w-20 text-right tabular-nums">{formatCost(w.costUsd)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
