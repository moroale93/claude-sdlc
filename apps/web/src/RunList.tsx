import type { Run } from "@foundry/shared";
import { formatCost, formatTime, STATUS_LABEL, STATUS_STYLE } from "./format";

interface Props {
  runs: Run[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function RunList({ runs, selectedId, onSelect }: Props) {
  if (runs.length === 0) {
    return <p className="px-4 py-6 text-sm text-zinc-400">No ad-hoc runs yet.</p>;
  }
  return (
    <ul className="pb-3">
      {runs.map((run) => (
        <li key={run.id}>
          <button
            type="button"
            onClick={() => onSelect(run.id)}
            className={`w-full border-l-2 px-4 py-2.5 text-left transition ${
              run.id === selectedId
                ? "border-zinc-900 bg-zinc-100"
                : "border-transparent hover:bg-zinc-50"
            }`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`size-2 shrink-0 rounded-full ${STATUS_STYLE[run.status].dot}`}
                title={STATUS_LABEL[run.status]}
              />
              <span className="font-mono text-xs font-semibold text-zinc-800">{run.agent}</span>
              <span className="ml-auto text-xs text-zinc-400">{formatTime(run.createdAt)}</span>
            </div>
            <p className="mt-1 line-clamp-2 text-xs text-zinc-600">{run.prompt}</p>
            <div className="mt-1 flex gap-3 text-[11px] text-zinc-400">
              <span>{STATUS_LABEL[run.status]}</span>
              {run.costUsd != null && <span>{formatCost(run.costUsd)}</span>}
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
