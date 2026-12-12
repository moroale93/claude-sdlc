import type { AgentInfo, Run, StoredEvent } from "@foundry/shared";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "./api";
import {
  errorText,
  formatCost,
  formatDuration,
  formatTokens,
  stageLabel,
  STATUS_LABEL,
  STATUS_STYLE,
} from "./format";
import { Timeline } from "./Timeline";

interface Props {
  run: Run;
  events: StoredEvent[];
  agent?: AgentInfo;
  /** Embedded in a work item: no reply box (the work item drives the session). */
  embedded?: boolean;
  /** Called with the new run when the user continues the session. */
  onContinued?: (runId: string) => void;
}

export const isActive = (run: Run) => run.status === "queued" || run.status === "running";

export function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled]);
  return now;
}

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wide text-zinc-400">{label}</div>
      <div className="font-mono text-sm text-zinc-800">{value}</div>
    </div>
  );
}

export function RunView({ run, events, agent, embedded = false, onContinued }: Props) {
  const active = isActive(run);
  const now = useNow(active);
  const [stopping, setStopping] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const durationMs = run.startedAt
    ? (run.endedAt ? Date.parse(run.endedAt) : now) - Date.parse(run.startedAt)
    : 0;

  // Follow the end of the timeline unless the user scrolled up to read.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [events.length]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const stop = async () => {
    setStopping(true);
    setActionError(null);
    try {
      await api.stopRun(run.id);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setStopping(false);
    }
  };

  const canReply = !embedded && !active && Boolean(run.sessionId) && !run.workItemId;
  const sendReply = async () => {
    if (!reply.trim() || sending) return;
    setSending(true);
    setActionError(null);
    try {
      const next = await api.replyRun(run.id, reply.trim());
      setReply("");
      onContinued?.(next.id);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setSending(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void sendReply();
  };

  return (
    <div className="flex h-full flex-col">
      <div
        className={`shrink-0 border-b border-zinc-200 bg-white ${embedded ? "px-4 py-3" : "px-6 py-4"}`}
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="font-mono text-base font-semibold">{run.agent}</h2>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${STATUS_STYLE[run.status].badge}`}
              >
                {STATUS_LABEL[run.status]}
              </span>
              {run.stage && (
                <span className="text-xs text-zinc-500">stage {stageLabel(run.stage)}</span>
              )}
              {run.parentRunId && (
                <span className="text-xs text-zinc-500">· continues the previous session</span>
              )}
            </div>
            {!embedded && (
              <p className="mt-1 truncate font-mono text-xs text-zinc-500" title={run.cwd}>
                {run.cwd}
              </p>
            )}
          </div>
          {active && (
            <button
              type="button"
              onClick={stop}
              disabled={stopping}
              className="rounded-md border border-rose-300 px-3 py-1.5 text-sm font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
            >
              {stopping ? "Stopping…" : "Stop"}
            </button>
          )}
        </div>

        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-zinc-600 select-none">
            <span className="line-clamp-1 inline">{run.prompt}</span>
          </summary>
          <p className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md bg-zinc-50 p-3 text-zinc-700">
            {run.prompt}
          </p>
        </details>

        <div className="mt-3 flex flex-wrap gap-x-8 gap-y-3">
          <Stat label="Model" value={run.model ?? agent?.model ?? "—"} />
          <Stat label="Duration" value={run.startedAt ? formatDuration(durationMs) : "—"} />
          <Stat
            label="Cost"
            value={`${formatCost(run.costUsd)}${agent ? ` / ${formatCost(agent.maxBudgetUsd)}` : ""}`}
          />
          <Stat label="Turns" value={run.numTurns == null ? "—" : String(run.numTurns)} />
          <Stat
            label="Tokens in / out"
            value={`${formatTokens(run.inputTokens)} / ${formatTokens(run.outputTokens)}`}
          />
        </div>

        {(run.error || actionError) && (
          <p className="mt-3 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md bg-rose-50 px-3 py-2 font-mono text-xs text-rose-700">
            {actionError ?? run.error}
          </p>
        )}
      </div>

      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <Timeline events={events} cwd={run.cwd} active={active} />
      </div>

      {canReply && (
        <div className="shrink-0 border-t border-zinc-200 bg-white px-6 py-3">
          <div className="flex items-end gap-2">
            <textarea
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              placeholder="Continue this session: ask a follow-up or give the next instruction…"
              className="min-w-0 flex-1 resize-y rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
            />
            <button
              type="button"
              onClick={() => void sendReply()}
              disabled={!reply.trim() || sending}
              className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40"
            >
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
