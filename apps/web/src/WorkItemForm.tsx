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
      <form onSubmit={submit} className="mx-auto max-w-3xl px-8 py-12">
        <p className="eyebrow text-brand-600">New work item</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">
          What should we build?
        </h2>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-slate-600">
          Describe the change in your own words. Agents take it through every stage on a branch of
          its own, and nothing moves on until you approve it.
        </p>

        <ol className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Plan", "intake → intent.md"],
            ["Design", "designer → spec.md · architect → architecture.md"],
            ["Build", "planner → plan.md · implementer → code"],
            ["Test & review", "verifier · reviewer → PR"],
          ].map(([h, d], i) => (
            <li key={h} className="card p-4">
              <div className="flex items-center gap-2">
                <span className="grid size-6 place-items-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700 ring-1 ring-brand-200">
                  {i + 1}
                </span>
                <span className="text-sm font-semibold text-slate-900">{h}</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-500">{d}</p>
            </li>
          ))}
        </ol>

        <div className="card mt-8 space-y-7 p-7">
          <label className="block">
            <span className="field-label">What should change, and why?</span>
            <textarea
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              onKeyDown={onKeyDown}
              rows={7}
              autoFocus
              placeholder="E.g. Customers abandon checkout when the card is declined: show a clear error and let them retry without re-entering the address."
              className="field resize-y text-[15px] leading-relaxed"
            />
          </label>

          <div>
            <label className="block">
              <span className="field-label">
                Repository{" "}
                <span className="font-normal text-slate-400">
                  optional · leave empty to start a new project
                </span>
              </span>
              <input
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                list="foundry-repos"
                placeholder="Path to an existing repository, or a name"
                spellCheck={false}
                className="field font-mono"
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
              <div className="mt-3 flex flex-wrap gap-2">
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
                    {r.workItems > 0 && <span className="ml-1.5 opacity-60">{r.workItems}</span>}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600 ring-1 ring-slate-200/70">
              {repoHint(repo, repos, nameSource)} Foundry branches from the repository&apos;s
              current HEAD into a separate worktree: your checkout is not touched until you merge.
            </p>
          </div>

          <label className="block">
            <span className="field-label">
              Title{" "}
              <span className="font-normal text-slate-400">
                optional · the intake agent proposes one
              </span>
            </span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              className="field"
            />
          </label>

          {error && (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">
              {error}
            </p>
          )}

          <div className="flex items-center gap-3 border-t border-slate-100 pt-6">
            <button type="submit" disabled={!canSubmit} className="btn btn-primary px-5">
              {submitting ? "Creating…" : "Start work item"}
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

const chip = (selected: boolean) =>
  `rounded-full px-3 py-1 text-xs font-medium transition ${
    selected
      ? "bg-brand-600 text-white shadow-sm"
      : "bg-white text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50 hover:ring-slate-400"
  }`;
