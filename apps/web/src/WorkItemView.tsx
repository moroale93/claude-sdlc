import type {
  AgentInfo,
  GateDecisionKind,
  RestartRequest,
  Run,
  Stage,
  StoredEvent,
  WorkItem,
  WorkItemDetail,
} from "@foundry/shared";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api";
import {
  errorText,
  formatCost,
  formatDuration,
  formatTime,
  GATE_ROLE,
  ITEM_STATUS_LABEL,
  ITEM_STATUS_STYLE,
  ROLE_LABEL,
  shortSha,
  STAGE_AGENT,
  stageLabel,
  STAGES,
  STATUS_STYLE,
} from "./format";
import { useReviewNotes, type ReviewNotes } from "./reviewNotes";
import { isActive, RunView, useNow } from "./RunView";
import { AuditPanel, DiffPanel, DocumentPanel, VerdictBadge } from "./WorkItemPanels";

interface Props {
  item: WorkItem;
  /** All runs known to the client (live via WebSocket). */
  runs: Run[];
  events: Record<string, StoredEvent[]>;
  agents: AgentInfo[];
  epoch: number;
  loadRun: (id: string) => Promise<void>;
  onSelectItem: (id: string) => void;
  onDeleted: () => void;
}

type Tab = "document" | "changes" | "activity" | "audit";

const STAGE_INDEX = Object.fromEntries(STAGES.map((s, i) => [s.stage, i])) as Record<Stage, number>;

function Stepper({
  item,
  detail,
  selected,
  onSelect,
}: {
  item: WorkItem;
  detail: WorkItemDetail | null;
  selected: Stage;
  onSelect: (s: Stage) => void;
}) {
  const current = STAGE_INDEX[item.stage];
  const closed = item.status === "rejected";
  return (
    <ol className="flex items-stretch gap-1 overflow-x-auto">
      {STAGES.map((s, i) => {
        const state =
          i < current || item.status === "merged" || (s.stage === "done" && item.status === "done")
            ? "done"
            : i === current
              ? closed
                ? "closed"
                : "current"
              : "todo";
        const latest = detail?.artifacts.filter((a) => a.stage === s.stage).at(-1);
        const style = {
          done: "border-emerald-300 bg-emerald-50 text-emerald-800",
          current: "border-zinc-900 bg-white text-zinc-900 ring-1 ring-zinc-900",
          closed: "border-zinc-300 bg-zinc-100 text-zinc-500 line-through",
          todo: "border-zinc-200 bg-zinc-50 text-zinc-400",
        }[state];
        return (
          <li key={s.stage} className="min-w-28 flex-1">
            <button
              type="button"
              onClick={() => onSelect(s.stage)}
              disabled={s.stage === "done"}
              className={`h-full w-full rounded-md border px-2 py-1.5 text-left transition ${style} ${
                selected === s.stage && s.stage !== "done"
                  ? "outline outline-2 outline-sky-400"
                  : ""
              }`}
            >
              <div className="flex items-center gap-1 text-xs font-semibold">
                {state === "done" && "✓ "}
                {s.label}
                {latest && <VerdictBadge verdict={latest.verdict} />}
              </div>
              <div className="truncate font-mono text-[10px] opacity-80">
                {s.artifact || (item.status === "merged" ? "merged" : "approved")}
                {latest && latest.version > 1 ? ` v${latest.version}` : ""}
              </div>
              <div className="text-[10px] opacity-70">
                {GATE_ROLE[s.stage]
                  ? `gate: ${ROLE_LABEL[GATE_ROLE[s.stage]!]}`
                  : s.stage === "build"
                    ? "→ auto-verified"
                    : ""}
              </div>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function ActionPanel({
  item,
  detail,
  activeRun,
  onShowActivity,
  onSelectItem,
  review,
}: {
  item: WorkItem;
  detail: WorkItemDetail | null;
  activeRun: Run | undefined;
  onShowActivity: () => void;
  onSelectItem: (id: string) => void;
  /** Draft comments on the document under review, while its gate is open. */
  review: ReviewNotes | null;
}) {
  const [comment, setComment] = useState("");
  const [answers, setAnswers] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(item.status === "drafting" || item.status === "awaiting_approval");

  useEffect(() => {
    setComment("");
    setAnswers([]);
    setError(null);
  }, [item.id, item.stage, item.status]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      setComment("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const role = GATE_ROLE[item.stage];
  const notes = review?.notes ?? [];
  const latest = detail?.artifacts.filter((a) => a.stage === item.stage).at(-1);
  const lastVerification = detail?.verifications.at(-1);
  const box = "rounded-lg border p-4";
  const btn =
    "rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40";
  const textarea =
    "w-full resize-y rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900 focus:ring-1 focus:ring-zinc-900";

  let body: ReactNode = null;
  switch (item.status) {
    case "drafting":
      body = (
        <div className={`${box} border-sky-200 bg-sky-50`}>
          <div className="flex items-center gap-2 text-sm text-sky-900">
            <span className="size-2 animate-pulse rounded-full bg-sky-500" />
            {item.stage === "test" && !activeRun ? (
              <span>Running the repository's verification command…</span>
            ) : (
              <span>
                <b className="font-mono">{activeRun?.agent ?? STAGE_AGENT[item.stage]}</b> is
                working on {stageLabel(item.stage)}
                {item.buildAttempts > 0 && item.stage === "build"
                  ? ` (rework #${item.buildAttempts})`
                  : ""}
                …
              </span>
            )}
            <span className="ml-auto text-xs text-sky-700">
              {formatDuration(now - Date.parse(item.stageEnteredAt))}
            </span>
            {activeRun && (
              <button
                type="button"
                onClick={onShowActivity}
                className="text-xs text-sky-800 underline"
              >
                Watch live
              </button>
            )}
          </div>
        </div>
      );
      break;

    case "needs_input":
      body = (
        <div className={`${box} border-violet-200 bg-violet-50`}>
          <div className="mb-2 text-sm font-semibold text-violet-900">
            The {STAGE_AGENT[item.stage]} agent needs your input
          </div>
          <ol className="space-y-3">
            {item.pendingQuestions.map((q, i) => (
              <li key={`${i}:${q}`}>
                <label
                  htmlFor={`answer-${i}`}
                  className="mb-1 block text-sm font-medium text-violet-950"
                >
                  {i + 1}. {q}
                </label>
                <textarea
                  id={`answer-${i}`}
                  value={answers[i] ?? ""}
                  onChange={(e) =>
                    setAnswers((prev) => {
                      const next = [...prev];
                      next[i] = e.target.value;
                      return next;
                    })
                  }
                  rows={2}
                  placeholder="Your answer (leave empty to let the agent decide)"
                  className={textarea}
                />
              </li>
            ))}
          </ol>
          {(() => {
            const filled = item.pendingQuestions.filter((_, i) => answers[i]?.trim()).length;
            return (
              <div className="mt-3 flex items-center gap-3">
                <button
                  type="button"
                  disabled={filled === 0 || busy !== null}
                  onClick={() =>
                    void act("reply", async () => {
                      await api.reply(item.id, {
                        answers: item.pendingQuestions.map((_, i) => answers[i]?.trim() ?? ""),
                      });
                      setAnswers([]);
                    })
                  }
                  className={`${btn} bg-violet-700 text-white hover:bg-violet-800`}
                >
                  {busy === "reply" ? "Sending…" : "Send all answers"}
                </button>
                <span className="text-xs text-violet-800">
                  {filled} of {item.pendingQuestions.length} answered · the agent continues the same
                  session
                </span>
              </div>
            );
          })()}
        </div>
      );
      break;

    case "awaiting_approval":
      body = (
        <div className={`${box} border-amber-200 bg-amber-50`}>
          <div className="flex flex-wrap items-center gap-2 text-sm text-amber-950">
            <b>Gate · {stageLabel(item.stage)}</b>
            <span>
              {latest?.path.split("/").at(-1)} v{latest?.version} is committed and waiting for the{" "}
              <b>{role ? ROLE_LABEL[role] : "reviewer"}</b>
            </span>
            {latest && <VerdictBadge verdict={latest.verdict} />}
            <span className="ml-auto text-xs text-amber-800">
              waiting {formatDuration(now - Date.parse(latest?.createdAt ?? item.updatedAt))}
            </span>
          </div>
          {item.stage === "test" && lastVerification && (
            <p className="mt-1 text-xs text-amber-900">
              Verification <span className="font-mono">{lastVerification.command}</span>:{" "}
              <b>{lastVerification.passed ? "passed" : "failed"}</b>
              {item.buildAttempts > 0 && ` · ${item.buildAttempts} automatic rework(s)`}
            </p>
          )}
          <p className="mt-1 text-xs text-amber-800">
            {item.stage === "test" || item.stage === "review"
              ? "Read the report and the Changes tab. Requesting changes sends the work back to the implementer."
              : "Read the document below. Requesting changes sends your comment to the same agent session."}
          </p>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            placeholder={
              notes.length
                ? "Overall comment (optional: your comments on the document are sent too)"
                : "Comment (required to request changes or reject; recorded in the commit)"
            }
            className={`${textarea} mt-3`}
          />
          {review && (
            <div className="mt-3">
              <div className="mb-1 text-xs font-semibold text-amber-950">
                Comments on the document ({notes.length})
              </div>
              {notes.length === 0 ? (
                <p className="text-xs text-amber-800">
                  Select text in the document below to comment on a specific passage.
                </p>
              ) : (
                <ol className="space-y-2">
                  {notes.map((n, i) => (
                    <li
                      key={n.id}
                      className="flex gap-2 rounded-md border border-amber-200 bg-white p-2 text-sm"
                    >
                      <span className="shrink-0 text-xs font-semibold text-amber-800">
                        {i + 1}.
                      </span>
                      <div className="min-w-0 flex-1">
                        <blockquote className="line-clamp-2 border-l-2 border-amber-300 pl-2 text-xs text-zinc-600">
                          {n.quote}
                        </blockquote>
                        <p className="mt-1 whitespace-pre-wrap text-zinc-900">{n.comment}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => review.remove(n.id)}
                        className="shrink-0 self-start text-xs text-zinc-500 hover:text-rose-700"
                        aria-label={`Remove comment ${i + 1}`}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {(
              [
                [
                  "accept",
                  `Accept as ${role ? ROLE_LABEL[role] : "reviewer"}`,
                  "bg-emerald-700 text-white hover:bg-emerald-800",
                ],
                [
                  "changes",
                  "Request changes",
                  "border border-amber-400 bg-white text-amber-900 hover:bg-amber-100",
                ],
                [
                  "reject",
                  "Reject",
                  "border border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100",
                ],
              ] as [GateDecisionKind, string, string][]
            ).map(([decision, label, cls]) => (
              <button
                key={decision}
                type="button"
                disabled={
                  busy !== null || (decision !== "accept" && !comment.trim() && !notes.length)
                }
                onClick={() =>
                  void act(decision, async () => {
                    await api.gate(item.id, {
                      decision,
                      comment: comment.trim() || undefined,
                      annotations: notes.length
                        ? notes.map(({ quote, comment }) => ({ quote, comment }))
                        : undefined,
                    });
                    review?.clear();
                  })
                }
                className={`${btn} ${cls}`}
              >
                {busy === decision ? "…" : label}
              </button>
            ))}
          </div>
        </div>
      );
      break;

    case "failed":
      body = (
        <div className={`${box} border-rose-200 bg-rose-50`}>
          <div className="text-sm font-semibold text-rose-900">{stageLabel(item.stage)} failed</div>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-xs text-rose-800">
            {item.error}
          </pre>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void act("retry", () => api.retry(item.id))}
            className={`${btn} mt-3 bg-rose-700 text-white hover:bg-rose-800`}
          >
            {busy === "retry" ? "Retrying…" : `Retry ${stageLabel(item.stage)}`}
          </button>
        </div>
      );
      break;

    case "done":
    case "merged":
      body = (
        <div className={`${box} border-emerald-200 bg-emerald-50`}>
          <div className="text-sm text-emerald-950">
            {item.status === "merged" ? (
              <>
                <b>Merged</b> into <span className="font-mono">{item.baseBranch}</span> as{" "}
                <span className="font-mono">{shortSha(item.mergedSha)}</span>.
              </>
            ) : (
              <>
                <b>Approved by the code owner.</b> Branch{" "}
                <span className="font-mono">{item.branch}</span> is ready to ship.
              </>
            )}
            {item.prUrl && (
              <>
                {" "}
                Pull request:{" "}
                <a href={item.prUrl} target="_blank" rel="noreferrer" className="underline">
                  {item.prUrl}
                </a>
              </>
            )}
          </div>
          {item.status === "done" && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act("merge", () => api.merge(item.id))}
                className={`${btn} bg-emerald-700 text-white hover:bg-emerald-800`}
              >
                {busy === "merge" ? "Merging…" : `Merge into ${item.baseBranch}`}
              </button>
              {!item.prUrl && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act("pr", () => api.pullRequest(item.id))}
                  className={`${btn} border border-emerald-400 bg-white text-emerald-900 hover:bg-emerald-100`}
                >
                  {busy === "pr" ? "Opening…" : "Push & open GitHub PR"}
                </button>
              )}
            </div>
          )}
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium text-emerald-900">
              Maintain: report an incident on this change
            </summary>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              placeholder="What went wrong in production? It becomes a new work item, linked to this one."
              className={`${textarea} mt-2`}
            />
            <button
              type="button"
              disabled={!comment.trim() || busy !== null}
              onClick={() =>
                void act("incident", async () => {
                  const child = await api.incident(item.id, { description: comment.trim() });
                  onSelectItem(child.id);
                })
              }
              className={`${btn} mt-2 bg-zinc-900 text-white hover:bg-zinc-700`}
            >
              {busy === "incident" ? "Filing…" : "File incident → new intent"}
            </button>
          </details>
        </div>
      );
      break;

    case "rejected":
      body = (
        <div className={`${box} border-zinc-200 bg-zinc-50 text-sm text-zinc-700`}>
          Rejected at the {stageLabel(item.stage)} gate. The branch keeps the documents and the
          reason.
        </div>
      );
      break;
  }

  return (
    <div>
      {body}
      {error && (
        <p className="mt-2 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>
      )}
    </div>
  );
}

function ActivityPanel({
  runs,
  events,
  agents,
  loadRun,
  epoch,
}: {
  runs: Run[];
  events: Record<string, StoredEvent[]>;
  agents: AgentInfo[];
  loadRun: (id: string) => Promise<void>;
  epoch: number;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const shown = runs.find((r) => r.id === selectedId) ?? runs.at(-1);
  const shownId = shown?.id;
  useEffect(() => {
    if (shownId) loadRun(shownId).catch(() => {});
  }, [shownId, epoch, loadRun]);

  if (!shown) return <p className="p-6 text-sm text-zinc-500">No agent runs yet.</p>;
  return (
    <div className="flex h-full min-h-0">
      <ul className="w-56 shrink-0 overflow-y-auto border-r border-zinc-200 bg-white py-2">
        {runs.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => setSelectedId(r.id)}
              className={`w-full px-3 py-1.5 text-left text-xs ${
                r.id === shown.id ? "bg-zinc-100" : "hover:bg-zinc-50"
              }`}
            >
              <div className="flex items-center gap-1.5">
                <span className={`size-1.5 rounded-full ${STATUS_STYLE[r.status].dot}`} />
                <span className="font-mono font-semibold">{r.agent}</span>
                <span className="ml-auto text-zinc-400">{r.stage && stageLabel(r.stage)}</span>
              </div>
              <div className="pl-3 text-zinc-500">
                {formatTime(r.createdAt)} · {formatCost(r.costUsd)}
                {r.parentRunId ? " · resumed" : ""}
              </div>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0 flex-1">
        <RunView
          key={shown.id}
          run={shown}
          events={events[shown.id] ?? []}
          agent={agents.find((a) => a.name === shown.agent)}
          embedded
        />
      </div>
    </div>
  );
}

/**
 * Offers to start the item over from the stage shown: that stage and every later one are
 * discarded (documents, code, approvals, verifications) and the stage's agent runs again.
 */
function RestartBar({ item, stage }: { item: WorkItem; stage: Stage }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [stage]);

  const index = STAGE_INDEX[stage];
  if (
    stage === "done" ||
    index > STAGE_INDEX[item.stage] ||
    item.status === "merged" ||
    item.prUrl
  ) {
    return null;
  }
  const later = STAGES.slice(index).filter((s) => s.stage !== "done");
  const files = later.map((s) => s.artifact);
  const touchesCode = later.some((s) => s.stage === "build");
  const label = stageLabel(stage);

  const restart = async () => {
    const reason = window.prompt(
      `Restart from ${label}?\n\n` +
        `This stops the agent if one is running and discards ${files.join(", ")}` +
        `${touchesCode ? ", the code changes" : ""} and their approvals. The ${STAGE_AGENT[stage]} ` +
        `agent then starts ${label} again from a fresh session.\n\n` +
        "Reason (optional, recorded in the restart commit):",
      "",
    );
    if (reason === null) return;
    setBusy(true);
    setError(null);
    try {
      await api.restart(item.id, {
        stage: stage as RestartRequest["stage"],
        comment: reason || undefined,
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl items-center gap-3 px-6 pt-4 text-xs text-zinc-500">
      <span className="flex-1">
        {index === STAGE_INDEX[item.stage]
          ? `Start ${label} over from scratch.`
          : `Go back to ${label}: ${files.join(", ")}${touchesCode ? " and the code" : ""} will be discarded.`}
      </span>
      {error && <span className="text-rose-700">{error}</span>}
      <button
        type="button"
        onClick={() => void restart()}
        disabled={busy}
        className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 font-medium text-zinc-700 transition hover:border-amber-400 hover:bg-amber-50 hover:text-amber-800 disabled:opacity-40"
      >
        {busy ? "Restarting…" : `Restart from ${label}`}
      </button>
    </div>
  );
}

/** Asks for confirmation, then deletes the item: worktree, branch and records. */
function DeleteButton({ item, onDeleted }: { item: WorkItem; onDeleted: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    const lost =
      item.status === "merged"
        ? "Its merged commits stay in the repository."
        : item.prUrl
          ? "Commits not merged stay only on the pushed pull request branch."
          : "Commits not merged are lost.";
    const ok = window.confirm(
      `Delete "${item.title}"?\n\n` +
        `This stops its agent if one is running, removes the worktree and the branch ` +
        `${item.branch}, and deletes its runs, documents and approvals from Foundry. ${lost}\n\n` +
        `The repository itself is kept.`,
    );
    if (!ok) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteWorkItem(item.id);
      onDeleted();
    } catch (err) {
      setError(errorText(err));
      setDeleting(false);
    }
  };

  return (
    <div className="shrink-0 text-right">
      <button
        type="button"
        onClick={() => void remove()}
        disabled={deleting}
        className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
      >
        {deleting ? "Deleting…" : "Delete"}
      </button>
      {error && <p className="mt-1 max-w-64 text-xs text-rose-700">{error}</p>}
    </div>
  );
}

export function WorkItemView({
  item,
  runs,
  events,
  agents,
  epoch,
  loadRun,
  onSelectItem,
  onDeleted,
}: Props) {
  const [detail, setDetail] = useState<WorkItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("document");
  const [docStage, setDocStage] = useState<Stage>(item.stage === "done" ? "review" : item.stage);

  // Live runs come over the WebSocket; the detail fills in older ones.
  const liveRuns = useMemo(() => runs.filter((r) => r.workItemId === item.id), [runs, item.id]);
  const runsKey = liveRuns.map((r) => `${r.id}:${r.status}`).join(",");
  const itemRuns = useMemo(() => {
    const byId = new Map((detail?.runs ?? []).map((r) => [r.id, r]));
    for (const r of liveRuns) byId.set(r.id, r);
    return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, [detail, liveRuns]);
  const activeRun = itemRuns.find(isActive);

  const refresh = useCallback(() => {
    api
      .workItem(item.id)
      .then((d) => {
        setDetail(d);
        setError(null);
      })
      .catch((err) => setError(errorText(err)));
  }, [item.id]);

  useEffect(refresh, [refresh, item.updatedAt, runsKey, epoch]);

  // Follow the pipeline: show the document of the stage the item just moved to.
  useEffect(() => {
    setDocStage(item.stage === "done" ? "review" : item.stage);
  }, [item.stage]);
  useEffect(() => setTab("document"), [item.id]);

  // Draft comments belong to the latest version of the document whose gate is open.
  const underReview =
    item.status === "awaiting_approval"
      ? detail?.artifacts.filter((a) => a.stage === item.stage).at(-1)
      : undefined;
  const review = useReviewNotes(
    underReview ? `${item.id}:${underReview.stage}:v${underReview.version}` : null,
  );
  const gateReview = underReview ? review : null;

  const totalCost = itemRuns.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  const parent = detail?.item.parentId;

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 space-y-3 border-b border-zinc-200 bg-white px-6 py-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">{item.title}</h2>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${ITEM_STATUS_STYLE[item.status].badge}`}
              >
                {ITEM_STATUS_LABEL[item.status]}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-zinc-500">
              <span className="font-mono" title={item.worktreePath}>
                {item.branch}
              </span>
              <span className="font-mono" title={item.repoPath}>
                from {item.baseBranch}@{shortSha(item.baseSha)} · {item.repoPath.split("/").at(-1)}
              </span>
              <span>
                {itemRuns.length} runs · {formatCost(totalCost)}
              </span>
              {parent && (
                <button type="button" onClick={() => onSelectItem(parent)} className="underline">
                  follow-up of an earlier item
                </button>
              )}
              {detail?.children.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onSelectItem(c.id)}
                  className="underline"
                >
                  incident: {c.title}
                </button>
              ))}
            </div>
          </div>
          <DeleteButton item={item} onDeleted={onDeleted} />
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer text-zinc-600 select-none">
            <span className="line-clamp-1 inline">Request: {item.idea}</span>
          </summary>
          <p className="mt-2 whitespace-pre-wrap rounded-md bg-zinc-50 p-3 text-zinc-700">
            {item.idea}
          </p>
        </details>
        <Stepper
          item={item}
          detail={detail}
          selected={docStage}
          onSelect={(s) => {
            setDocStage(s);
            setTab("document");
          }}
        />
        <ActionPanel
          item={item}
          detail={detail}
          activeRun={activeRun}
          onShowActivity={() => setTab("activity")}
          onSelectItem={onSelectItem}
          review={gateReview}
        />
        {error && <p className="text-sm text-rose-700">{error}</p>}
        <nav className="-mb-4 flex gap-1">
          {(
            [
              ["document", `Document · ${stageLabel(docStage)}`],
              ["changes", "Changes"],
              ["activity", `Activity${activeRun ? " ●" : ""}`],
              ["audit", "Audit trail"],
            ] as [Tab, string][]
          ).map(([t, label]) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`rounded-t-md border-x border-t px-3 py-1.5 text-sm ${
                tab === t
                  ? "border-zinc-200 bg-zinc-50 font-medium text-zinc-900"
                  : "border-transparent text-zinc-500 hover:text-zinc-800"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </div>

      <div className={`min-h-0 flex-1 ${tab === "activity" ? "" : "overflow-y-auto"}`}>
        {!detail ? (
          <p className="p-6 text-sm text-zinc-500">Loading…</p>
        ) : tab === "document" ? (
          <>
            <RestartBar item={item} stage={docStage} />
            <DocumentPanel
              detail={detail}
              stage={docStage}
              review={docStage === item.stage ? gateReview : null}
            />
          </>
        ) : tab === "changes" ? (
          <DiffPanel itemId={item.id} refreshKey={item.updatedAt} />
        ) : tab === "activity" ? (
          <ActivityPanel
            runs={itemRuns}
            events={events}
            agents={agents}
            loadRun={loadRun}
            epoch={epoch}
          />
        ) : (
          <AuditPanel detail={detail} />
        )}
      </div>
    </div>
  );
}
