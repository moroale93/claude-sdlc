import type { Run } from "@foundry/shared";
import { formatCost, formatAgo, formatTime, STATUS_LABEL, STATUS_STYLE } from "./format";

interface Props {
  runs: Run[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function RunList({ runs, selectedId, onSelect }: Props) {
  if (runs.length === 0) {
    return <p className="px-3 py-2 text-sm text-slate-500">No ad-hoc runs yet.</p>;
  }
  return (
    <ul className="space-y-0.5">
      {runs.map((run) => {
        const selected = run.id === selectedId;
        return (
          <li key={run.id}>
            <button
              type="button"
              onClick={() => onSelect(run.id)}
              className={`group w-full rounded-lg px-3 py-2.5 text-left transition ${
                selected ? "bg-white/10" : "hover:bg-white/5"
              }`}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className={`size-2 shrink-0 rounded-full ${STATUS_STYLE[run.status].dot}`}
                  title={STATUS_LABEL[run.status]}
                />
                <span
                  className={`font-mono text-xs font-semibold ${selected ? "text-white" : "text-slate-200"}`}
                >
                  {run.agent}
                </span>
                <span
                  className="ml-auto text-[11px] text-slate-600"
                  title={formatTime(run.createdAt)}
                >
                  {formatAgo(run.createdAt)}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 pl-[18px] text-xs text-slate-400">{run.prompt}</p>
              <div className="mt-1 flex gap-2 pl-[18px] text-[11px] text-slate-500">
                <span>{STATUS_LABEL[run.status]}</span>
                {run.costUsd != null && <span>· {formatCost(run.costUsd)}</span>}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
