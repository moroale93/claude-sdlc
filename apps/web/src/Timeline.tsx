import type { AgentEvent, StoredEvent } from "@foundry/shared";
import { formatCost, formatDuration, formatTokens, summarizeToolInput } from "./format";

type Ev<K extends AgentEvent["kind"]> = Extract<AgentEvent, { kind: K }>;

type Item =
  | { type: "event"; seq: number; event: AgentEvent }
  | { type: "tool"; seq: number; use: Ev<"tool_use">; result?: Ev<"tool_result"> };

/** Raggruppa ogni tool_use con il suo tool_result, mantenendo l'ordine. */
export function buildItems(events: StoredEvent[]): Item[] {
  const items: Item[] = [];
  const toolIndex = new Map<string, number>();
  for (const { seq, event } of events) {
    if (event.kind === "tool_use") {
      toolIndex.set(event.toolUseId, items.length);
      items.push({ type: "tool", seq, use: event });
    } else if (event.kind === "tool_result" && toolIndex.has(event.toolUseId)) {
      const item = items[toolIndex.get(event.toolUseId)!];
      if (item?.type === "tool") item.result = event;
    } else {
      items.push({ type: "event", seq, event });
    }
  }
  return items;
}

/** Stage agents answer with JSON: show what they decided, the document lives in the work item. */
function StructuredSummary({ output }: { output: unknown }) {
  const o = (output ?? {}) as {
    status?: string;
    questions?: string[];
    verdict?: string;
    document?: string;
  };
  return (
    <div className="space-y-1 text-sm text-zinc-800">
      <div className="text-xs text-zinc-600">
        Returned <b>{o.status ?? "output"}</b>
        {o.verdict && o.verdict !== "none" && (
          <>
            {" "}
            · verdict <b className="uppercase">{o.verdict}</b>
          </>
        )}
        {o.document ? ` · document of ${o.document.length.toLocaleString()} characters` : ""}
      </div>
      {o.questions && o.questions.length > 0 && (
        <ol className="list-decimal pl-5">
          {o.questions.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

function SubagentTag({ parent }: { parent: string | null }) {
  return parent ? (
    <span className="mr-2 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-700">
      subagent
    </span>
  ) : null;
}

function ToolCard({
  use,
  result,
  cwd,
  active,
}: {
  use: Ev<"tool_use">;
  result?: Ev<"tool_result">;
  cwd: string;
  active: boolean;
}) {
  const state = result ? (result.isError ? "error" : "ok") : active ? "pending" : "none";
  const icon = { ok: "✓", error: "✕", pending: "…", none: "·" }[state];
  const iconStyle = {
    ok: "text-emerald-600",
    error: "text-rose-600",
    pending: "text-sky-600 animate-pulse",
    none: "text-zinc-400",
  }[state];

  return (
    <details className="group rounded-md border border-zinc-200 bg-white">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm select-none">
        <span className={`w-3 text-center font-bold ${iconStyle}`}>{icon}</span>
        <SubagentTag parent={use.parentToolUseId} />
        <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-zinc-700">
          {use.name}
        </span>
        <span className="truncate font-mono text-xs text-zinc-500">
          {summarizeToolInput(use.name, use.input, cwd)}
        </span>
      </summary>
      <div className="space-y-2 border-t border-zinc-100 p-3">
        <pre className="max-h-64 overflow-auto rounded bg-zinc-50 p-2 font-mono text-xs text-zinc-700">
          {JSON.stringify(use.input, null, 2)}
        </pre>
        {result && (
          <pre
            className={`max-h-96 overflow-auto rounded p-2 font-mono text-xs whitespace-pre-wrap ${
              result.isError ? "bg-rose-50 text-rose-800" : "bg-zinc-900 text-zinc-100"
            }`}
          >
            {result.content || "(no output)"}
          </pre>
        )}
      </div>
    </details>
  );
}

function EventRow({ event }: { event: AgentEvent }) {
  switch (event.kind) {
    case "init":
      return (
        <p className="text-xs text-zinc-400">
          Session started · <span className="font-mono">{event.model}</span> · {event.tools.length}{" "}
          tools
        </p>
      );
    case "text":
      return (
        <div className="rounded-md bg-white px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap text-zinc-800 shadow-sm ring-1 ring-zinc-200">
          <SubagentTag parent={event.parentToolUseId} />
          {event.text}
        </div>
      );
    case "permission_denied":
      return (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200">
          Blocked by the guard: <b className="font-mono">{event.tool}</b> — {event.reason}
        </p>
      );
    case "result":
      return (
        <div
          className={`rounded-md px-4 py-3 ring-1 ${
            event.isError ? "bg-rose-50 ring-rose-200" : "bg-emerald-50 ring-emerald-200"
          }`}
        >
          <div className="mb-1 flex flex-wrap gap-x-4 text-xs font-medium text-zinc-600">
            <span>{event.isError ? `Ended with an error (${event.subtype})` : "Final result"}</span>
            <span>{formatCost(event.costUsd)}</span>
            <span>{event.numTurns} turns</span>
            <span>{formatDuration(event.durationMs)}</span>
            <span>
              {formatTokens(event.inputTokens)} in / {formatTokens(event.outputTokens)} out
            </span>
          </div>
          {!event.text && event.structuredOutput != null && (
            <StructuredSummary output={event.structuredOutput} />
          )}
          {event.text && (
            <div className="text-sm leading-relaxed whitespace-pre-wrap text-zinc-800">
              {event.text}
            </div>
          )}
          {event.errors.length > 0 && (
            <pre className="mt-2 font-mono text-xs whitespace-pre-wrap text-rose-700">
              {event.errors.join("\n")}
            </pre>
          )}
        </div>
      );
    case "error":
      return (
        <pre className="rounded-md bg-rose-50 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-rose-700 ring-1 ring-rose-200">
          {event.message}
        </pre>
      );
    case "tool_use":
    case "tool_result":
      return null; // rendered by ToolCard
  }
}

export function Timeline({
  events,
  cwd,
  active,
}: {
  events: StoredEvent[];
  cwd: string;
  active: boolean;
}) {
  if (events.length === 0) {
    return (
      <p className="text-sm text-zinc-400">
        {active ? "Waiting for the agent to start…" : "No events recorded."}
      </p>
    );
  }
  return (
    <ol className="mx-auto max-w-4xl space-y-2">
      {buildItems(events).map((item) => (
        <li key={item.seq}>
          {item.type === "tool" ? (
            <ToolCard use={item.use} result={item.result} cwd={cwd} active={active} />
          ) : (
            <EventRow event={item.event} />
          )}
        </li>
      ))}
    </ol>
  );
}
