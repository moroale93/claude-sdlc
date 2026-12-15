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
      <form onSubmit={submit} className="mx-auto max-w-3xl px-8 py-12">
        <p className="eyebrow text-brand-600">Ad-hoc run</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">
          Ask an agent directly
        </h2>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-slate-600">
          Start a temporary agent on a folder, outside the pipeline. It can only touch that folder.
        </p>

        {agentsError && (
          <p className="mt-6 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">
            Could not load agents: {agentsError}
          </p>
        )}

        <div className="card mt-8 space-y-7 p-7">
          <fieldset>
            <legend className="field-label">Agent</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              {agents.map((a) => {
                const selected = a.name === agentName;
                return (
                  <button
                    key={a.name}
                    type="button"
                    onClick={() => setAgentName(a.name)}
                    aria-pressed={selected}
                    className={`rounded-xl p-3.5 text-left transition ${
                      selected
                        ? "bg-brand-50 ring-2 ring-brand-500"
                        : "bg-white ring-1 ring-slate-200 hover:ring-slate-300"
                    }`}
                  >
                    <div
                      className={`font-mono text-sm font-semibold ${selected ? "text-brand-800" : "text-slate-900"}`}
                    >
                      {a.name}
                    </div>
                    <div className="mt-1 line-clamp-3 text-xs leading-relaxed text-slate-500">
                      {a.description}
                    </div>
                  </button>
                );
              })}
            </div>
            {agent && (
              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-500">
                <span>
                  Model <b className="font-medium text-slate-800">{agent.model ?? "default"}</b>
                </span>
                <span>
                  Max turns <b className="font-medium text-slate-800">{agent.maxTurns}</b>
                </span>
                <span>
                  Budget{" "}
                  <b className="font-medium text-slate-800">{formatCost(agent.maxBudgetUsd)}</b>
                </span>
                <span className="flex flex-wrap gap-1">
                  {agent.tools.map((t) => (
                    <span key={t} className="tag font-mono">
                      {t}
                    </span>
                  ))}
                </span>
              </div>
            )}
          </fieldset>

          <label className="block">
            <span className="field-label">Working folder</span>
            <input
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="/Users/you/projects/my-repo"
              spellCheck={false}
              className="field font-mono"
            />
            <span className="field-hint">
              Absolute path. An ad-hoc run works directly in this folder: for real changes, start a
              work item instead (it gets its own branch and worktree).
            </span>
          </label>

          <label className="block">
            <span className="field-label">Prompt</span>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={onKeyDown}
              rows={6}
              placeholder="E.g. Explain how authentication works in this codebase."
              className="field resize-y text-[15px] leading-relaxed"
            />
          </label>

          {error && (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">
              {error}
            </p>
          )}

          <div className="flex items-center gap-3 border-t border-slate-100 pt-6">
            <button type="submit" disabled={!canSubmit} className="btn btn-primary px-5">
              {submitting ? "Starting…" : "Start agent"}
            </button>
            <kbd className="rounded-md bg-slate-100 px-1.5 py-0.5 font-sans text-xs text-slate-500 ring-1 ring-slate-200">
              ⌘ Enter
            </kbd>
          </div>
        </div>
      </form>
    </div>
  );
}
