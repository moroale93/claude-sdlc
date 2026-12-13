import type { RepoList } from "@foundry/shared";
import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { api } from "./api";
import { errorText } from "./format";

interface Props {
  onCreated: (id: string) => void;
}

/** Same rule as the server: the folder name of a new repository. */
function repoNameFrom(text: string): string {
  const name = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return name || "app";
}

const BARE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** What the server will do with the repository field, in words. */
function repoHint(repo: string, list: RepoList | null, nameSource: string): string {
  const dir = list?.projectsDir ?? "the projects folder";
  const value = repo.trim();
  if (!value) {
    return `A new repository will be created: ${dir}/${repoNameFrom(nameSource)}.`;
  }
  if (BARE_NAME.test(value)) {
    const existing = list?.repos.find((r) => r.path === `${dir}/${value}`);
    return existing
      ? `Existing repository: ${existing.path}.`
      : `A new repository will be created: ${dir}/${value}.`;
  }
  return "Existing repository: any folder inside it works.";
}

export function WorkItemForm({ onCreated }: Props) {
  const [idea, setIdea] = useState("");
  const [repo, setRepo] = useState("");
  const [title, setTitle] = useState("");
  const [repos, setRepos] = useState<RepoList | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .repos()
      .then(setRepos)
      .catch(() => setRepos(null));
  }, []);

  const canSubmit = Boolean(idea.trim()) && !submitting;
  const nameSource = title.trim() || idea.trim().split("\n")[0] || "";

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const item = await api.createWorkItem({
        idea: idea.trim(),
        repo: repo.trim() || undefined,
        title: title.trim() || undefined,
      });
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
            Describe the change in your own words. Agents take it through intent, product design,
            architecture, plan, build, test and review on a branch of its own; you approve every
            stage.
          </p>
        </div>

        <ol className="grid grid-cols-2 gap-2 text-xs text-zinc-600 sm:grid-cols-4">
          {[
            ["1 · Plan", "intake → intent.md"],
            ["2 · Design", "designer → spec.md, architect → architecture.md"],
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

        <div>
          <label className="block">
            <span className="mb-2 block text-sm font-medium">
              Repository{" "}
              <span className="font-normal text-zinc-400">
                (optional — leave empty to start a new project)
              </span>
            </span>
            <input
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              list="foundry-repos"
              placeholder="Path to an existing repository, or a name"
              spellCheck={false}
              className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900"
            />
          </label>
          <datalist id="foundry-repos">
            {repos?.repos.map((r) => (
              <option key={r.path} value={r.path}>
                {r.name}
              </option>
            ))}
          </datalist>
          {repos && repos.repos.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button type="button" onClick={() => setRepo("")} className={chip(!repo.trim())}>
                + New project
              </button>
              {repos.repos.slice(0, 8).map((r) => (
                <button
                  key={r.path}
                  type="button"
                  title={r.path}
                  onClick={() => setRepo(r.path)}
                  className={chip(repo.trim() === r.path)}
                >
                  {r.name}
                  {r.workItems > 0 && <span className="ml-1 text-zinc-400">{r.workItems}</span>}
                </button>
              ))}
            </div>
          )}
          <span className="mt-2 block text-xs text-zinc-500">
            {repoHint(repo, repos, nameSource)}
          </span>
          <span className="mt-1 block text-xs text-zinc-400">
            Foundry branches from the repository&apos;s current HEAD into a separate worktree: your
            checkout is not touched until you merge.
          </span>
        </div>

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

const chip = (selected: boolean) =>
  `rounded-full border px-2.5 py-1 text-xs transition ${
    selected
      ? "border-zinc-900 bg-zinc-900 text-white"
      : "border-zinc-300 bg-white text-zinc-700 hover:border-zinc-500"
  }`;
