import type { Run, StoredEvent, WorkItem, WsMessage } from "@foundry/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

const MAX_RECONNECT_DELAY_MS = 10_000;

function upsertBy<T extends { id: string }>(list: T[], value: T, key: (t: T) => string): T[] {
  const others = list.filter((x) => x.id !== value.id);
  return [value, ...others].sort((a, b) => key(b).localeCompare(key(a)));
}

const upsertRun = (runs: Run[], run: Run) => upsertBy(runs, run, (r) => r.createdAt);
const upsertItem = (items: WorkItem[], item: WorkItem) => upsertBy(items, item, (i) => i.updatedAt);

function merge(existing: StoredEvent[] = [], incoming: StoredEvent[]): StoredEvent[] {
  const bySeq = new Map(existing.map((e) => [e.seq, e]));
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * Live app state: runs, their events and work items.
 * History over REST, updates over a WebSocket that reconnects on its own.
 */
export function useFoundry() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  const [events, setEvents] = useState<Record<string, StoredEvent[]>>({});
  const [connected, setConnected] = useState(false);
  /** Grows on every (re)connection: whatever depends on history reloads it. */
  const [epoch, setEpoch] = useState(0);

  const addEvents = useCallback((runId: string, incoming: StoredEvent[]) => {
    setEvents((prev) => ({ ...prev, [runId]: merge(prev[runId], incoming) }));
  }, []);

  const loadRun = useCallback(
    async (id: string) => {
      const detail = await api.run(id);
      setRuns((prev) => upsertRun(prev, detail.run));
      addEvents(id, detail.events);
    },
    [addEvents],
  );

  useEffect(() => {
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${proto}://${location.host}/api/ws`);
      socket.onopen = () => {
        attempt = 0;
        setConnected(true);
        setEpoch((n) => n + 1);
        api
          .runs()
          .then(setRuns)
          .catch(() => {});
        api
          .workItems()
          .then(setWorkItems)
          .catch(() => {});
      };
      socket.onmessage = (ev) => {
        const message = JSON.parse(String(ev.data)) as WsMessage;
        if (message.type === "run") setRuns((prev) => upsertRun(prev, message.run));
        else if (message.type === "workItem")
          setWorkItems((prev) => upsertItem(prev, message.item));
        else if (message.type === "workItemDeleted")
          setWorkItems((prev) => prev.filter((i) => i.id !== message.id));
        else addEvents(message.event.runId, [message.event]);
      };
      socket.onclose = () => {
        setConnected(false);
        if (closed) return;
        const delay = Math.min(500 * 2 ** attempt++, MAX_RECONNECT_DELAY_MS);
        retry = setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      socket?.close();
    };
  }, [addEvents]);

  return { runs, workItems, events, connected, epoch, loadRun };
}
