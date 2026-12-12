import type { AgentInfo } from "@foundry/shared";
import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { api } from "./api";
import { formatCost } from "./format";

interface Props {
  agents: AgentInfo[];
  agentsError: string | null;
  onCreated: (runId: string) => void;
}

export function RunForm({ agents, agentsError, onCreated }: Props) {
  const [agentName, setAgentName] = useState("");
  const [cwd, setCwd] = useState("");
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!agentName && agents[0]) setAgentName(agents[0].name);
  }, [agents, agentName]);

  const agent = agents.find((a) => a.name === agentName);
  const canSubmit = Boolean(agent && cwd.trim() && prompt.trim()) && !submitting;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const run = await api.createRun({ agent: agentName, cwd: cwd.trim(), prompt: prompt.trim() });
      onCreated(run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
  };

  return (
    <div className="h-full overflow-y-auto">
      <form onSubmit={submit} className="mx-auto max-w-2xl space-y-6 p-8">
        <div>
          <h2 className="text-lg font-semibold">New ad-hoc run</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Start a temporary agent on a folder, outside the pipeline. It can only touch that
            folder.
          </p>
        </div>

        {agentsError && (
          <p className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">
            Could not load agents: {agentsError}
          </p>
        )}

        <fieldset>
          <legend className="mb-2 text-sm font-medium">Agent</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {agents.map((a) => (
              <button
                key={a.name}
                type="button"
                onClick={() => setAgentName(a.name)}
                aria-pressed={a.name === agentName}
                className={`rounded-lg border p-3 text-left transition ${
                  a.name === agentName
                    ? "border-zinc-900 bg-white ring-1 ring-zinc-900"
                    : "border-zinc-200 bg-white hover:border-zinc-400"
                }`}
              >
                <div className="font-mono text-sm font-semibold">{a.name}</div>
                <div className="mt-1 line-clamp-3 text-xs text-zinc-500">{a.description}</div>
              </button>
            ))}
          </div>
          {agent && (
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-zinc-500">
              <span>
                Model: <b className="font-medium text-zinc-700">{agent.model ?? "default"}</b>
              </span>
              <span>
                Max turns: <b className="font-medium text-zinc-700">{agent.maxTurns}</b>
              </span>
              <span>
                Budget:{" "}
                <b className="font-medium text-zinc-700">{formatCost(agent.maxBudgetUsd)}</b>
              </span>
              <span className="flex flex-wrap gap-1">
                {agent.tools.map((t) => (
                  <span
                    key={t}
                    className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-zinc-700"
                  >
                    {t}
                  </span>
                ))}
              </span>
            </div>
          )}
        </fieldset>

        <label className="block">
          <span className="mb-2 block text-sm font-medium">Working folder</span>
          <input
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
            placeholder="/Users/you/projects/my-repo"
            spellCheck={false}
            className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
          />
          <span className="mt-1 block text-xs text-zinc-400">
            Absolute path. An ad-hoc run works directly in this folder: for real changes, start a
            work item instead (it gets its own branch and worktree).
          </span>
        </label>

        <label className="block">
          <span className="mb-2 block text-sm font-medium">Prompt</span>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={onKeyDown}
            rows={7}
            placeholder="E.g. Explain how authentication works in this codebase."
            className="w-full resize-y rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
          />
        </label>

        {error && <p className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? "Starting…" : "Start agent"}
          </button>
          <span className="text-xs text-zinc-400">⌘ + Enter</span>
        </div>
      </form>
    </div>
  );
}
