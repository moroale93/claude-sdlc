import type { WorkItem } from "@foundry/shared";
import {
  formatAgo,
  formatTime,
  ITEM_STATUS_LABEL,
  ITEM_STATUS_STYLE,
  NEEDS_HUMAN,
  stageLabel,
} from "./format";

interface Props {
  items: WorkItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function WorkItemList({ items, selectedId, onSelect }: Props) {
  if (items.length === 0) {
    return <p className="px-3 py-2 text-sm text-slate-500">No work items yet.</p>;
  }
  return (
    <ul className="space-y-0.5">
      {items.map((item) => {
        const selected = item.id === selectedId;
        const needsYou = NEEDS_HUMAN.includes(item.status);
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onSelect(item.id)}
              className={`group w-full rounded-lg px-3 py-2.5 text-left transition ${
                selected ? "bg-white/10" : "hover:bg-white/5"
              }`}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className={`size-2 shrink-0 rounded-full ${ITEM_STATUS_STYLE[item.status].dot}`}
                />
                <span
                  className={`line-clamp-1 text-sm font-medium ${
                    selected ? "text-white" : "text-slate-200 group-hover:text-white"
                  }`}
                >
                  {item.title}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 pl-[18px] text-xs">
                <span className="shrink-0 text-slate-500">{stageLabel(item.stage)}</span>
                <span className="text-slate-600">·</span>
                <span
                  className={`truncate ${needsYou ? "font-medium text-amber-300" : "text-slate-500"}`}
                >
                  {ITEM_STATUS_LABEL[item.status]}
                </span>
                <span
                  className="ml-auto shrink-0 text-[11px] text-slate-600"
                  title={formatTime(item.updatedAt)}
                >
                  {formatAgo(item.updatedAt)}
                </span>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
