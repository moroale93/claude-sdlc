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
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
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

/** Sets the colored edge of a `.callout`. */
const accent = (color: string) => ({ "--callout-accent": color }) as CSSProperties;

function Check({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="none" aria-hidden>
      <path
        d="M3.5 8.5l3 3 6-7"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The pipeline as a track of steps; clicking one shows its document. */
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
    <ol className="grid grid-cols-8">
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
        const isSelected = selected === s.stage && s.stage !== "done";
        const dot = {
          done: "bg-emerald-500 text-white",
          current: {
            drafting: "bg-sky-500 text-white ring-4 ring-sky-100",
            needs_input: "bg-brand-600 text-white ring-4 ring-brand-100",
            awaiting_approval: "bg-amber-500 text-white ring-4 ring-amber-100",
            failed: "bg-rose-500 text-white ring-4 ring-rose-100",
            done: "bg-emerald-500 text-white",
            merged: "bg-emerald-500 text-white",
            rejected: "bg-slate-400 text-white",
          }[item.status],
          closed: "bg-slate-300 text-white",
          todo: "bg-white text-slate-400 ring-1 ring-slate-300",
        }[state];
        const sub = s.artifact
          ? `${s.artifact}${latest && latest.version > 1 ? ` · v${latest.version}` : ""}`
          : item.status === "merged"
            ? "merged"
            : "approved";
        return (
          <li key={s.stage} className="relative">
            {i < STAGES.length - 1 && (
              <span
                className={`absolute top-[22px] left-1/2 h-0.5 w-full ${
                  i < current || item.status === "merged" ? "bg-emerald-400" : "bg-slate-200"
                }`}
              />
            )}
            <button
              type="button"
              onClick={() => onSelect(s.stage)}
              disabled={s.stage === "done"}
              title={
                GATE_ROLE[s.stage]
                  ? `Gate: ${ROLE_LABEL[GATE_ROLE[s.stage]!]}`
                  : s.stage === "build"
                    ? "No gate: verified automatically in Test"
                    : undefined
              }
              className={`relative flex w-full flex-col items-center rounded-xl px-1 pt-2 pb-2 text-center transition disabled:cursor-default ${
                isSelected ? "bg-slate-100" : "hover:bg-slate-50"
              }`}
            >
              <span
                className={`relative z-10 grid size-7 place-items-center rounded-full text-xs font-semibold ${dot} ${
                  state === "current" && item.status === "drafting" ? "animate-pulse" : ""
                }`}
              >
                {state === "done" ? <Check /> : i + 1}
              </span>
              <span
                className={`mt-2 flex items-center gap-1 text-xs ${
                  state === "todo"
                    ? "text-slate-400"
                    : state === "current"
                      ? "font-semibold text-slate-900"
                      : "font-medium text-slate-700"
                } ${state === "closed" ? "line-through" : ""}`}
              >
                {s.label}
              </span>
              <span className="mt-0.5 flex max-w-full items-center gap-1 truncate font-mono text-[10px] text-slate-400">
                {latest && latest.verdict !== "none" ? (
                  <VerdictBadge verdict={latest.verdict} />
                ) : (
                  sub
                )}
              </span>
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
  // Test and Review judge the code: sending work back goes to the implementer, and a failed
  // report already says what to fix, so no comment is needed.
  const codeStage = item.stage === "test" || item.stage === "review";
  const findings = codeStage && latest?.verdict === "fail";
  const style = accent(ITEM_STATUS_STYLE[item.status].accent);

  let body: ReactNode = null;
  switch (item.status) {
    case "drafting":
      body = (
        <div className="callout flex items-center gap-4" style={style}>
          <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-sky-50 ring-1 ring-sky-200">
            <span className="pulse-ring size-2.5 rounded-full bg-sky-500 text-sky-500/50" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-slate-900">
              {item.stage === "test" && !activeRun ? (
                "Running the repository's verification command…"
              ) : (
                <>
                  <span className="font-mono">{activeRun?.agent ?? STAGE_AGENT[item.stage]}</span>{" "}
                  is working on {stageLabel(item.stage)}
                  {item.buildAttempts > 0 && item.stage === "build"
                    ? ` (rework #${item.buildAttempts})`
                    : ""}
                  …
                </>
              )}
            </div>
            <div className="mt-0.5 text-sm text-slate-500">
              Running for {formatDuration(now - Date.parse(item.stageEnteredAt))}. You will be asked
              when there is something to decide.
            </div>
          </div>
          {activeRun && (
            <button type="button" onClick={onShowActivity} className="btn btn-secondary">
              Watch live
            </button>
          )}
        </div>
      );
      break;

    case "needs_input": {
      const filled = item.pendingQuestions.filter((_, i) => answers[i]?.trim()).length;
      body = (
        <div className="callout" style={style}>
          <div className="flex items-baseline gap-3">
            <h3 className="text-[15px] font-semibold text-slate-900">
              The {STAGE_AGENT[item.stage]} agent has {item.pendingQuestions.length} question
              {item.pendingQuestions.length === 1 ? "" : "s"} for you
            </h3>
            <span className="ml-auto text-xs text-slate-500">
              {filled} of {item.pendingQuestions.length} answered
            </span>
          </div>
          <ol className="mt-4 space-y-4">
            {item.pendingQuestions.map((q, i) => (
              <li key={`${i}:${q}`} className="flex gap-3">
                <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700 ring-1 ring-brand-200">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor={`answer-${i}`}
                    className="mb-2 block text-sm leading-relaxed font-medium text-slate-800"
                  >
                    {q}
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
                    className="field resize-y"
                  />
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-5 flex items-center gap-3 border-t border-slate-100 pt-4 pl-9">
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
              className="btn btn-primary"
            >
              {busy === "reply" ? "Sending…" : "Send all answers"}
            </button>
            <span className="text-xs text-slate-500">The agent continues the same session.</span>
          </div>
        </div>
      );
      break;
    }

    case "awaiting_approval":
      body = (
        <div className="callout" style={style}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="pill bg-amber-50 text-amber-800 ring-amber-200">
              Gate · {stageLabel(item.stage)}
            </span>
            <h3 className="text-[15px] font-semibold text-slate-900">
              Your decision as {role ? ROLE_LABEL[role] : "reviewer"}
            </h3>
            {latest && <VerdictBadge verdict={latest.verdict} />}
            <span className="ml-auto text-xs text-slate-500">
              waiting {formatDuration(now - Date.parse(latest?.createdAt ?? item.updatedAt))}
            </span>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            <span className="font-mono text-slate-800">{latest?.path.split("/").at(-1)}</span> v
            {latest?.version} is committed.{" "}
            {codeStage
              ? "Read the report and the Changes tab. Sending it back to Build hands the work to the implementer, then it goes through Test and Review again."
              : "Read the document below. Requesting changes sends your comments to the same agent session."}
          </p>
          {findings && (
            <div className="mt-3 flex gap-3 rounded-lg bg-rose-50 px-3.5 py-3 text-sm leading-relaxed text-rose-900 ring-1 ring-rose-200">
              <span aria-hidden className="mt-0.5 text-base leading-none">
                ↺
              </span>
              <p>
                The {item.stage === "review" ? "reviewer" : "verifier"} found problems
                {item.buildAttempts > 0 &&
                  ` after ${item.buildAttempts} automatic rework${item.buildAttempts > 1 ? "s" : ""}`}
                . <b>Send back to Build</b> gives the implementer the findings of{" "}
                <span className="font-mono">{latest?.path.split("/").at(-1)}</span>; add a comment
                below only if you want to say more.
              </p>
            </div>
          )}
          {item.stage === "test" && lastVerification && (
            <p className="mt-2 text-sm text-slate-600">
              Verification <span className="font-mono">{lastVerification.command}</span>{" "}
              <b className={lastVerification.passed ? "text-emerald-700" : "text-rose-700"}>
                {lastVerification.passed ? "passed" : "failed"}
              </b>
              {item.buildAttempts > 0 && ` · ${item.buildAttempts} automatic rework(s)`}
            </p>
          )}

          {review && (
            <div className="mt-4">
              <div className="eyebrow mb-2">Comments on the document · {notes.length}</div>
              {notes.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-300 px-3 py-2.5 text-sm text-slate-500">
                  Select text in the document below to comment on a specific passage.
                </p>
              ) : (
                <ol className="space-y-2">
                  {notes.map((n, i) => (
                    <li
                      key={n.id}
                      className="flex gap-3 rounded-lg bg-amber-50/60 p-3 text-sm ring-1 ring-amber-200/70"
                    >
                      <span className="grid size-5 shrink-0 place-items-center rounded-full bg-amber-400 text-[11px] font-bold text-white">
                        {i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <blockquote className="line-clamp-2 border-l-2 border-amber-300 pl-2 text-xs text-slate-500 italic">
                          {n.quote}
                        </blockquote>
                        <p className="mt-1 whitespace-pre-wrap text-slate-900">{n.comment}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => review.remove(n.id)}
                        className="btn btn-ghost btn-sm self-start hover:text-rose-700"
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

          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
            placeholder={
              notes.length
                ? "Overall comment (optional: your comments on the document are sent too)"
                : findings
                  ? "Comment (optional when sending back: the findings are sent anyway)"
                  : "Comment (required to request changes or reject; recorded in the commit)"
            }
            className="field mt-4 resize-y"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            {(
              [
                ["accept", `Accept as ${role ? ROLE_LABEL[role] : "reviewer"}`, "btn-success"],
                [
                  "changes",
                  codeStage ? "↺ Send back to Build" : "Request changes",
                  findings ? "btn-primary" : "btn-secondary",
                ],
                ["reject", "Reject", "btn-ghost"],
              ] as [GateDecisionKind, string, string][]
            ).map(([decision, label, cls]) => (
              <button
                key={decision}
                type="button"
                disabled={
                  busy !== null ||
                  (decision !== "accept" &&
                    !comment.trim() &&
                    !notes.length &&
                    !(decision === "changes" && findings))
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
                className={`btn ${cls}`}
              >
                {decision === "accept" && <Check />}
                {busy === decision ? "…" : label}
              </button>
            ))}
          </div>
        </div>
      );
      break;

    case "failed":
      body = (
        <div className="callout" style={style}>
          <h3 className="text-[15px] font-semibold text-rose-800">
            {stageLabel(item.stage)} failed
          </h3>
          <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-rose-50 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-rose-800 ring-1 ring-rose-100">
            {item.error}
          </pre>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void act("retry", () => api.retry(item.id))}
            className="btn btn-danger mt-4"
          >
            {busy === "retry" ? "Retrying…" : `Retry ${stageLabel(item.stage)}`}
          </button>
        </div>
      );
      break;

    case "done":
    case "merged":
      body = (
        <div className="callout" style={style}>
          <div className="flex items-start gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-emerald-500 text-white">
              <Check className="size-4" />
            </span>
            <div className="min-w-0 flex-1 text-sm leading-relaxed text-slate-700">
              {item.status === "merged" ? (
                <>
                  <b className="text-[15px] text-slate-900">Merged</b> into{" "}
                  <span className="font-mono">{item.baseBranch}</span> as{" "}
                  <span className="font-mono">{shortSha(item.mergedSha)}</span>.
                </>
              ) : (
                <>
                  <b className="text-[15px] text-slate-900">Approved by the code owner.</b> Branch{" "}
                  <span className="font-mono">{item.branch}</span> is ready to ship.
                </>
              )}
              {item.prUrl && (
                <>
                  {" "}
                  Pull request:{" "}
                  <a
                    href={item.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium text-brand-700 underline"
                  >
                    {item.prUrl}
                  </a>
                </>
              )}
            </div>
          </div>
          {item.status === "done" && (
            <div className="mt-4 flex flex-wrap gap-2 pl-11">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void act("merge", () => api.merge(item.id))}
                className="btn btn-success"
              >
                {busy === "merge" ? "Merging…" : `Merge into ${item.baseBranch}`}
              </button>
              {!item.prUrl && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void act("pr", () => api.pullRequest(item.id))}
                  className="btn btn-secondary"
                >
                  {busy === "pr" ? "Opening…" : "Push & open GitHub PR"}
                </button>
              )}
            </div>
          )}
          <details className="group mt-4 pl-11">
            <summary className="cursor-pointer text-sm font-medium text-slate-600 select-none hover:text-slate-900">
              Report an incident on this change
            </summary>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              placeholder="What went wrong in production? It becomes a new work item, linked to this one."
              className="field mt-3 resize-y"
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
              className="btn btn-dark mt-3"
            >
              {busy === "incident" ? "Filing…" : "File incident → new work item"}
            </button>
          </details>
        </div>
      );
      break;

    case "rejected":
      body = (
        <div className="callout text-sm text-slate-600" style={style}>
          <b className="text-slate-900">Rejected</b> at the {stageLabel(item.stage)} gate. The
          branch keeps the documents and the reason.
        </div>
      );
      break;
  }

  return (
    <div>
      {body}
      {error && (
        <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">
          {error}
        </p>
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

  if (!shown) return <Empty>No agent runs yet.</Empty>;
  return (
    <div className="card flex h-[calc(100vh-9rem)] min-h-[480px] overflow-hidden">
      <ul className="w-60 shrink-0 space-y-0.5 overflow-y-auto border-r border-slate-100 bg-slate-50/60 p-2">
        {runs.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => setSelectedId(r.id)}
              className={`w-full rounded-lg px-2.5 py-2 text-left text-xs transition ${
                r.id === shown.id
                  ? "bg-white shadow-card ring-1 ring-slate-900/[0.06]"
                  : "hover:bg-white/70"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className={`size-2 shrink-0 rounded-full ${STATUS_STYLE[r.status].dot}`} />
                <span className="font-mono font-semibold text-slate-800">{r.agent}</span>
                <span className="ml-auto truncate text-slate-400">
                  {r.stage && stageLabel(r.stage)}
                </span>
              </div>
              <div className="mt-0.5 pl-4 text-slate-500">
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

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="card px-6 py-12 text-center text-sm text-slate-500">
      <span>{children}</span>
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
    <div className="mb-3 flex items-center gap-3 text-xs text-slate-500">
      <span className="flex-1">
        {index === STAGE_INDEX[item.stage]
          ? `Not happy with ${label}? Start it over from scratch.`
          : `Go back to ${label}: ${files.join(", ")}${touchesCode ? " and the code" : ""} will be discarded.`}
      </span>
      {error && <span className="text-rose-700">{error}</span>}
      <button
        type="button"
        onClick={() => void restart()}
        disabled={busy}
        className="btn btn-sm btn-secondary hover:text-amber-800 hover:ring-amber-300"
      >
        {busy ? "Restarting…" : `↺ Restart from ${label}`}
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
        className="btn btn-sm btn-ghost hover:bg-rose-50 hover:text-rose-700"
      >
        {deleting ? "Deleting…" : "Delete"}
      </button>
      {error && <p className="mt-1 max-w-64 text-xs text-rose-700">{error}</p>}
    </div>
  );
}

function Meta({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      {children}
    </span>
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
  const repoName = item.repoPath.split("/").at(-1);

  return (
    <div className="h-full overflow-y-auto">
      <header className="border-b border-slate-200 bg-white pt-7 pb-4">
        <div className="mx-auto max-w-5xl px-8">
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <p className="eyebrow" title={item.repoPath}>
                {repoName} · work item
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-3">
                <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
                  {item.title}
                </h2>
                <span className={`pill ${ITEM_STATUS_STYLE[item.status].badge}`}>
                  <span className={`size-1.5 rounded-full ${ITEM_STATUS_STYLE[item.status].dot}`} />
                  {ITEM_STATUS_LABEL[item.status]}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500">
                <Meta title={item.worktreePath}>
                  <svg viewBox="0 0 16 16" className="size-3.5" fill="currentColor" aria-hidden>
                    <path d="M5 3.25a1.75 1.75 0 1 1-2.5 1.58v6.34a1.75 1.75 0 1 1 1.5 0V9.5A2.5 2.5 0 0 1 6.5 7h3A1 1 0 0 0 10.5 6v-.17a1.75 1.75 0 1 1 1.5 0V6a2.5 2.5 0 0 1-2.5 2.5h-3A1 1 0 0 0 5.5 9.5v1.67A1.75 1.75 0 1 1 4 11.17V4.83A1.75 1.75 0 0 1 5 3.25Z" />
                  </svg>
                  <span className="font-mono text-slate-700">{item.branch}</span>
                </Meta>
                <Meta title={item.repoPath}>
                  from{" "}
                  <span className="font-mono">
                    {item.baseBranch}@{shortSha(item.baseSha)}
                  </span>
                </Meta>
                <Meta>
                  {itemRuns.length} runs ·{" "}
                  <b className="font-medium text-slate-700">{formatCost(totalCost)}</b>
                </Meta>
                {parent && (
                  <button
                    type="button"
                    onClick={() => onSelectItem(parent)}
                    className="font-medium text-brand-700 hover:underline"
                  >
                    ← follow-up of an earlier item
                  </button>
                )}
                {detail?.children.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onSelectItem(c.id)}
                    className="font-medium text-rose-700 hover:underline"
                  >
                    incident: {c.title}
                  </button>
                ))}
              </div>
            </div>
            <DeleteButton item={item} onDeleted={onDeleted} />
          </div>

          <details className="group mt-4 rounded-lg bg-slate-50 ring-1 ring-slate-200/70">
            <summary className="flex cursor-pointer items-center gap-2 px-3.5 py-2.5 text-sm select-none">
              <span className="eyebrow shrink-0">Request</span>
              <span className="line-clamp-1 text-slate-600 group-open:hidden">{item.idea}</span>
            </summary>
            <p className="px-3.5 pb-3 text-sm leading-relaxed whitespace-pre-wrap text-slate-700">
              {item.idea}
            </p>
          </details>

          <div className="mt-5">
            <Stepper
              item={item}
              detail={detail}
              selected={docStage}
              onSelect={(s) => {
                setDocStage(s);
                setTab("document");
              }}
            />
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl space-y-5 px-8 py-6">
        <ActionPanel
          item={item}
          detail={detail}
          activeRun={activeRun}
          onShowActivity={() => setTab("activity")}
          onSelectItem={onSelectItem}
          review={gateReview}
        />
        {error && (
          <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">
            {error}
          </p>
        )}

        <div>
          <nav className="sticky top-0 z-20 mb-5 flex gap-6 border-b border-slate-200 bg-slate-100/90 backdrop-blur">
            {(
              [
                ["document", "Document", stageLabel(docStage)],
                ["changes", "Changes", null],
                ["activity", "Activity", activeRun ? "live" : String(itemRuns.length)],
                ["audit", "Audit trail", null],
              ] as [Tab, string, string | null][]
            ).map(([t, label, badge]) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`-mb-px flex items-center gap-2 border-b-2 py-3 text-sm font-medium transition ${
                  tab === t
                    ? "border-brand-600 text-slate-900"
                    : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
                }`}
              >
                {label}
                {badge && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      badge === "live"
                        ? "bg-sky-100 text-sky-700"
                        : tab === t
                          ? "bg-brand-100 text-brand-700"
                          : "bg-slate-200/70 text-slate-600"
                    }`}
                  >
                    {badge === "live" ? "● live" : badge}
                  </span>
                )}
              </button>
            ))}
          </nav>

          {!detail ? (
            <Empty>Loading…</Empty>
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
    </div>
  );
}
