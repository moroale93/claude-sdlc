import { useState, type FormEvent, type KeyboardEvent } from "react";
import { api } from "./api";
import { errorText } from "./format";

interface Props {
  onCreated: (id: string) => void;
}

const REPO_KEY = "foundry.lastRepo";

export function WorkItemForm({ onCreated }: Props) {
  const [idea, setIdea] = useState("");
  const [repo, setRepo] = useState(() => localStorage.getItem(REPO_KEY) ?? "");
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = Boolean(idea.trim() && repo.trim()) && !submitting;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const item = await api.createWorkItem({
        idea: idea.trim(),
        repo: repo.trim(),
        title: title.trim() || undefined,
      });
      localStorage.setItem(REPO_KEY, repo.trim());
      onCreated(item.id);
    } catch (err) {
      setError(errorText(err));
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
          <h2 className="text-lg font-semibold">New work item</h2>
          <p className="mt-1 text-sm text-zinc-500">
            Describe the change in your own words. Agents take it through intent, spec, plan, build,
            test and review on a branch of its own; you approve every stage.
          </p>
        </div>

        <ol className="grid grid-cols-2 gap-2 text-xs text-zinc-600 sm:grid-cols-4">
          {[
            ["1 · Plan", "intake → intent.md"],
            ["2 · Design", "designer → spec.md"],
            ["3 · Build", "planner → plan.md, implementer → code"],
            ["4 · Test & review", "verifier, reviewer → PR"],
          ].map(([h, d]) => (
            <li key={h} className="rounded-md border border-zinc-200 bg-white p-2">
              <div className="font-medium text-zinc-800">{h}</div>
              <div>{d}</div>
            </li>
          ))}
        </ol>

        <label className="block">
          <span className="mb-2 block text-sm font-medium">What should change, and why?</span>
          <textarea
            value={idea}
            onChange={(e) => setIdea(e.target.value)}
            onKeyDown={onKeyDown}
            rows={8}
            placeholder="E.g. Customers abandon checkout when the card is declined: show a clear error and let them retry without re-entering the address."
            className="w-full resize-y rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
          />
        </label>

        <label className="block">
          <span className="mb-2 block text-sm font-medium">Repository</span>
          <input
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            placeholder="/Users/you/projects/my-repo"
            spellCheck={false}
            className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
          />
          <span className="mt-1 block text-xs text-zinc-400">
            Any folder inside a git repository. Foundry branches from its current HEAD into a
            separate worktree: your checkout is not touched until you merge.
          </span>
        </label>

        <label className="block">
          <span className="mb-2 block text-sm font-medium">
            Title{" "}
            <span className="font-normal text-zinc-400">
              (optional — the intake agent proposes one)
            </span>
          </span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
          />
        </label>

        {error && <p className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? "Creating…" : "Start work item"}
          </button>
          <span className="text-xs text-zinc-400">⌘ + Enter</span>
        </div>
      </form>
    </div>
  );
}
