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
    <div className="card p-5">
      <div className="eyebrow">{label}</div>
      <div className="mt-2 text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
        {value}
      </div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

/** A thin horizontal bar, scaled to the largest value in its column. */
function Bar({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? Math.max(2, (value / max) * 100) : 0;
  return (
    <div className="mt-1 h-1.5 w-full rounded-full bg-slate-100">
      <div
        className="h-1.5 rounded-full bg-gradient-to-r from-brand-400 to-brand-600"
        style={{ width: `${width}%` }}
      />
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
  if (!m) return <p className="p-10 text-sm text-slate-500">Loading…</p>;

  const maxCost = Math.max(...m.stages.map((s) => s.costUsd));
  const maxWait = Math.max(...m.stages.map((s) => s.medianGateWaitMs ?? 0));

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-8 px-8 py-12">
        <div>
          <p className="eyebrow text-brand-600">Metrics</p>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">
            How delivery is going
          </h2>
          <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-slate-600">
            Where the time and money go across the pipeline, and how often humans send work back.
            Gate wait is the time a committed draft waited for a decision.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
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
              className={`pill py-1 ${
                ITEM_STATUS_STYLE[status as keyof typeof ITEM_STATUS_STYLE]?.badge ?? ""
              }`}
            >
              {ITEM_STATUS_LABEL[status as keyof typeof ITEM_STATUS_LABEL] ?? status}: {count}
            </span>
          ))}
        </div>

        <section className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/70 text-left text-xs text-slate-500">
              <tr>
                <th className="px-5 py-3 font-medium">Stage</th>
                <th className="px-5 py-3 font-medium">Runs</th>
                <th className="w-40 px-5 py-3 font-medium">Agent cost</th>
                <th className="px-5 py-3 font-medium">Agent time</th>
                <th className="px-5 py-3 font-medium">Decisions</th>
                <th className="px-5 py-3 font-medium">First-pass accept</th>
                <th className="w-40 px-5 py-3 font-medium">Median gate wait</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {m.stages.map((s) => (
                <tr key={s.stage}>
                  <td className="px-5 py-3 font-medium">{stageLabel(s.stage)}</td>
                  <td className="px-5 py-3 tabular-nums">{s.runs}</td>
                  <td className="px-5 py-3">
                    <div className="tabular-nums">{formatCost(s.costUsd)}</div>
                    <Bar value={s.costUsd} max={maxCost} />
                  </td>
                  <td className="px-5 py-3 tabular-nums">
                    {s.agentMs ? formatDuration(s.agentMs) : "—"}
                  </td>
                  <td className="px-5 py-3 text-xs tabular-nums">
                    {s.gates === 0 ? (
                      <span className="text-slate-400">
                        {s.stage === "build" ? "no gate" : "—"}
                      </span>
                    ) : (
                      <>
                        <span className="text-emerald-700">{s.accepted} ✓</span>{" "}
                        <span className="text-amber-700">{s.changesRequested} ↺</span>{" "}
                        <span className="text-slate-500">{s.rejected} ✕</span>
                      </>
                    )}
                  </td>
                  <td className="px-5 py-3 tabular-nums">{pct(s.firstPassRate)}</td>
                  <td className="px-5 py-3">
                    <div className="tabular-nums">{dur(s.medianGateWaitMs)}</div>
                    {s.medianGateWaitMs != null && <Bar value={s.medianGateWaitMs} max={maxWait} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section>
          <h3 className="mb-3 text-base font-semibold tracking-tight text-slate-900">
            Cost by work item
          </h3>
          {m.costByWorkItem.length === 0 ? (
            <p className="text-sm text-slate-400">No work items yet.</p>
          ) : (
            <ul className="card divide-y divide-slate-100 overflow-hidden">
              {m.costByWorkItem.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={() => onSelectItem(w.id)}
                    className="flex w-full items-center gap-3 px-5 py-3 text-left text-sm transition hover:bg-slate-50"
                  >
                    <span className={`size-2 rounded-full ${ITEM_STATUS_STYLE[w.status].dot}`} />
                    <span className="min-w-0 flex-1 truncate">{w.title}</span>
                    <span className="text-xs text-slate-500">{ITEM_STATUS_LABEL[w.status]}</span>
                    <span className="w-20 text-right font-medium text-slate-900 tabular-nums">
                      {formatCost(w.costUsd)}
                    </span>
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
