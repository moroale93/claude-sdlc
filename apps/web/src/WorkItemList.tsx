import type { WorkItem } from "@foundry/shared";
import {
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
    return <p className="px-4 py-3 text-sm text-zinc-400">No work items yet.</p>;
  }
  return (
    <ul>
      {items.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            onClick={() => onSelect(item.id)}
            className={`w-full border-l-2 px-4 py-2.5 text-left transition ${
              item.id === selectedId
                ? "border-zinc-900 bg-zinc-100"
                : "border-transparent hover:bg-zinc-50"
            }`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`size-2 shrink-0 rounded-full ${ITEM_STATUS_STYLE[item.status].dot}`}
              />
              <span className="line-clamp-1 text-sm font-medium text-zinc-800">{item.title}</span>
            </div>
            <div className="mt-1 flex items-center gap-2 pl-4 text-[11px] text-zinc-500">
              <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-700">
                {stageLabel(item.stage)}
              </span>
              <span
                className={NEEDS_HUMAN.includes(item.status) ? "font-semibold text-amber-700" : ""}
              >
                {ITEM_STATUS_LABEL[item.status]}
              </span>
              <span className="ml-auto text-zinc-400">{formatTime(item.updatedAt)}</span>
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
