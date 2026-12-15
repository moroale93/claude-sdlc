import type { Artifact, Stage, WorkItemDetail, WorkItemDiff } from "@foundry/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import type { ReviewNotes } from "./reviewNotes";
import {
  errorText,
  formatDuration,
  formatTime,
  ROLE_LABEL,
  shortSha,
  stageLabel,
  STAGES,
} from "./format";
import { Markdown } from "./Markdown";

export function VerdictBadge({ verdict }: { verdict: Artifact["verdict"] }) {
  if (verdict === "none") return null;
  return (
    <span
      className={`rounded-md px-1.5 py-0.5 font-sans text-[10px] font-bold tracking-wide uppercase ring-1 ring-inset ${
        verdict === "pass"
          ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
          : "bg-rose-50 text-rose-700 ring-rose-200"
      }`}
    >
      {verdict}
    </span>
  );
}

/** The committed documents of the work item, one stage at a time, every version kept. */
export function DocumentPanel({
  detail,
  stage,
  review,
}: {
  detail: WorkItemDetail;
  stage: Stage;
  /** Draft comments for the document under review; set while its gate is open. */
  review?: ReviewNotes | null;
}) {
  const versions = detail.artifacts.filter((a) => a.stage === stage);
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => setVersion(null), [stage]);
  const shown = versions.find((a) => a.version === version) ?? versions.at(-1);
  // Only the latest version is under review.
  const commentable = review != null && shown != null && shown === versions.at(-1);
  const docStages = STAGES.filter((s) => detail.artifacts.some((a) => a.stage === s.stage));

  if (!shown) {
    return (
      <div className="card px-6 py-12 text-center text-sm text-slate-500">
        No{" "}
        <span className="font-mono">
          {STAGES.find((s) => s.stage === stage)?.artifact || "document"}
        </span>{" "}
        yet{docStages.length > 0 ? ": pick another stage above." : "."}
      </div>
    );
  }
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <span className="rounded-md bg-white px-2 py-1 font-mono text-slate-700 ring-1 ring-slate-200">
          {shown.path}
        </span>
        <VerdictBadge verdict={shown.verdict} />
        <span>commit {shortSha(shown.commitSha)}</span>
        <span className="text-slate-300">·</span>
        <span>{formatTime(shown.createdAt)}</span>
        {versions.length > 1 && (
          <span className="ml-auto flex items-center gap-0.5 rounded-lg bg-slate-200/70 p-0.5">
            {versions.map((a) => (
              <button
                key={a.version}
                type="button"
                onClick={() => setVersion(a.version)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  a.version === shown.version
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                v{a.version}
              </button>
            ))}
          </span>
        )}
      </div>
      {commentable ? (
        <>
          <p className="mb-3 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200/70">
            <span aria-hidden>✎</span>
            Select text to comment on it. Comments go with your decision in the gate above
            {review.notes.length > 0 &&
              ` (${review.notes.length} comment${review.notes.length > 1 ? "s" : ""} so far)`}
            .
          </p>
          <CommentableArticle review={review}>
            <Markdown source={shown.content} />
          </CommentableArticle>
        </>
      ) : (
        <article className="card px-12 py-10">
          <div className="mx-auto max-w-3xl">
            <Markdown source={shown.content} />
          </div>
        </article>
      )}
    </div>
  );
}

const HIGHLIGHT = "review-note";

/** A range over the first line of `quote`, when it sits in one text node of `root`. */
function findText(root: Node, quote: string): Range | null {
  const needle = quote.split("\n")[0]!.trim();
  if (!needle) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = (node as Text).data.indexOf(needle);
    if (at >= 0) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      return range;
    }
  }
  return null;
}

interface PendingComment {
  quote: string;
  range: Range;
  top: number;
  left: number;
  editing: boolean;
}

/**
 * The document under review. Selecting text offers a "Comment" button; the comment is kept as a
 * draft (see reviewNotes.ts) and the commented passages are highlighted.
 */
function CommentableArticle({ review, children }: { review: ReviewNotes; children: ReactNode }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const ranges = useRef(new Map<string, Range>());
  const [pending, setPending] = useState<PendingComment | null>(null);
  const [draft, setDraft] = useState("");

  // Highlight commented passages (CSS Custom Highlight API, where the browser has it).
  useEffect(() => {
    const root = articleRef.current;
    if (!root || typeof Highlight === "undefined" || !("highlights" in CSS)) return;
    const found: Range[] = [];
    for (const note of review.notes) {
      let range = ranges.current.get(note.id);
      if (!range || !root.contains(range.commonAncestorContainer)) {
        range = findText(root, note.quote) ?? undefined;
        if (range) ranges.current.set(note.id, range);
      }
      if (range) found.push(range);
    }
    CSS.highlights.set(HIGHLIGHT, new Highlight(...found));
    return () => {
      CSS.highlights.delete(HIGHLIGHT);
    };
  }, [review.notes]);

  const onSelect = () => {
    const selection = window.getSelection();
    const root = articleRef.current;
    const wrap = wrapRef.current;
    if (!selection || selection.isCollapsed || !selection.rangeCount || !root || !wrap) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const quote = selection.toString().trim();
    if (!quote) return;
    const rect = range.getBoundingClientRect();
    const box = wrap.getBoundingClientRect();
    setDraft("");
    setPending({
      quote,
      range: range.cloneRange(),
      top: rect.bottom - box.top + 6,
      left: Math.max(0, Math.min(rect.left - box.left, box.width - 320)),
      editing: false,
    });
  };

  const cancel = () => {
    setPending(null);
    setDraft("");
  };
  const save = () => {
    if (!pending || !draft.trim()) return;
    const id = review.add(pending.quote, draft);
    ranges.current.set(id, pending.range);
    window.getSelection()?.removeAllRanges();
    cancel();
  };

  return (
    <div ref={wrapRef} className="relative">
      <article
        ref={articleRef}
        onMouseDown={() => {
          if (!pending?.editing) setPending(null);
        }}
        onMouseUp={onSelect}
        onKeyUp={onSelect}
        className="card px-12 py-10 ring-amber-300/60"
      >
        <div className="mx-auto max-w-3xl">{children}</div>
      </article>
      {pending && (
        <div className="absolute z-10 w-80" style={{ top: pending.top, left: pending.left }}>
          {pending.editing ? (
            <div className="rounded-xl bg-white p-3 shadow-pop ring-1 ring-slate-900/10">
              <blockquote className="mb-2 line-clamp-3 border-l-2 border-amber-300 pl-2 text-xs text-slate-500 italic">
                {pending.quote}
              </blockquote>
              <textarea
                autoFocus
                rows={3}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") cancel();
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
                }}
                placeholder="Your comment on this passage"
                className="field resize-y px-2.5 py-2"
              />
              <div className="mt-2 flex justify-end gap-2">
                <button type="button" onClick={cancel} className="btn btn-sm btn-ghost">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={save}
                  disabled={!draft.trim()}
                  className="btn btn-sm btn-primary"
                >
                  Add comment
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              // Keep the selection while clicking.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPending({ ...pending, editing: true })}
              className="btn btn-sm btn-dark shadow-pop"
            >
              Comment
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function diffLineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "text-slate-400";
  if (line.startsWith("+")) return "bg-emerald-50 text-emerald-900";
  if (line.startsWith("-")) return "bg-rose-50 text-rose-900";
  if (line.startsWith("@@")) return "bg-brand-50/70 text-brand-800";
  if (line.startsWith("diff --git"))
    return "mt-4 border-y border-slate-200 bg-slate-50 py-1.5 font-semibold text-slate-800 first:mt-0 first:border-t-0";
  return "text-slate-700";
}

/** Code changes on the branch since it was created (documents under intent/ excluded). */
export function DiffPanel({ itemId, refreshKey }: { itemId: string; refreshKey: string }) {
  const [diff, setDiff] = useState<WorkItemDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .diff(itemId)
      .then((d) => !cancelled && (setDiff(d), setError(null)))
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [itemId, refreshKey]);

  const empty = (text: string, cls = "text-slate-500") => (
    <div className={`card px-6 py-12 text-center text-sm ${cls}`}>{text}</div>
  );
  if (error) return empty(error, "text-rose-700");
  if (!diff) return empty("Loading…");
  if (!diff.patch) return empty("No code changes yet: the implementer works in the Build stage.");
  return (
    <div className="space-y-4">
      <pre className="card overflow-x-auto px-4 py-3 font-mono text-xs leading-relaxed text-slate-700">
        {diff.stat}
      </pre>
      <div className="card overflow-x-auto py-2 font-mono text-xs leading-6">
        {diff.patch.split("\n").map((line, i) => (
          <div key={i} className={`px-4 whitespace-pre ${diffLineClass(line)}`}>
            {line || " "}
          </div>
        ))}
      </div>
      {diff.truncated && (
        <p className="text-xs text-amber-700">Diff truncated: see the branch for the rest.</p>
      )}
      <p className="text-xs text-slate-400">
        {shortSha(diff.baseSha)}…{shortSha(diff.headSha)}
      </p>
    </div>
  );
}

type AuditEntry =
  | { kind: "artifact"; at: string; artifact: Artifact }
  | { kind: "gate"; at: string; gate: WorkItemDetail["gates"][number] }
  | { kind: "verification"; at: string; v: WorkItemDetail["verifications"][number] };

const DECISION_STYLE = {
  accept: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  changes: "bg-amber-50 text-amber-800 ring-amber-200",
  reject: "bg-slate-100 text-slate-700 ring-slate-300",
} as const;

const DECISION_LABEL = { accept: "Accepted", changes: "Changes requested", reject: "Rejected" };

/**
 * Who asked for what, what each agent produced and who approved it — the same record the
 * branch's git history holds (each row is a commit).
 */
export function AuditPanel({ detail }: { detail: WorkItemDetail }) {
  const entries: AuditEntry[] = [
    ...detail.artifacts.map((a) => ({ kind: "artifact" as const, at: a.createdAt, artifact: a })),
    ...detail.gates.map((g) => ({ kind: "gate" as const, at: g.decidedAt, gate: g })),
    ...detail.verifications.map((v) => ({ kind: "verification" as const, at: v.createdAt, v })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const runAgent = (runId: string) => detail.runs.find((r) => r.id === runId)?.agent ?? "agent";

  return (
    <div className="card px-10 py-8">
      <p className="mb-6 text-sm leading-relaxed text-slate-500">
        Every row is a commit on <span className="font-mono">{detail.item.branch}</span>. Agents
        author drafts; humans author decisions (<span className="font-mono">Approved-by</span> and{" "}
        <span className="font-mono">Approver-Role</span> trailers).
      </p>
      <ol className="relative ml-1.5 space-y-5 border-l-2 border-slate-100 pl-6">
        <li className="text-sm">
          <span className="absolute -left-[7px] mt-1 size-3 rounded-full ring-4 ring-white bg-slate-900" />
          <div className="text-xs text-slate-500">{formatTime(detail.item.createdAt)}</div>
          <div>
            Request submitted · branch from{" "}
            <span className="font-mono">
              {detail.item.baseBranch}@{shortSha(detail.item.baseSha)}
            </span>
          </div>
        </li>
        {entries.map((e, i) => (
          <li key={i} className="text-sm">
            <span
              className={`absolute -left-[7px] mt-1 size-3 rounded-full ring-4 ring-white ${
                e.kind === "gate"
                  ? "bg-amber-500"
                  : e.kind === "artifact"
                    ? "bg-sky-500"
                    : "bg-slate-400"
              }`}
            />
            <div className="text-xs text-slate-500">{formatTime(e.at)}</div>
            {e.kind === "artifact" && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{runAgent(e.artifact.runId)}</span> committed
                <span className="font-mono">
                  {e.artifact.path.split("/").at(-1)} v{e.artifact.version}
                </span>
                <VerdictBadge verdict={e.artifact.verdict} />
                <span className="font-mono text-xs text-slate-400">
                  {shortSha(e.artifact.commitSha)}
                </span>
              </div>
            )}
            {e.kind === "gate" && (
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`pill ${DECISION_STYLE[e.gate.decision]}`}>
                    {DECISION_LABEL[e.gate.decision]}
                  </span>
                  <span>
                    {stageLabel(e.gate.stage)} v{e.gate.artifactVersion} by{" "}
                    <b className="font-medium">{e.gate.approver}</b> as{" "}
                    {ROLE_LABEL[e.gate.role] ?? e.gate.role}
                  </span>
                  <span className="font-mono text-xs text-slate-400">
                    {shortSha(e.gate.commitSha)}
                  </span>
                </div>
                <div className="text-xs text-slate-500">
                  waited{" "}
                  {formatDuration(Date.parse(e.gate.decidedAt) - Date.parse(e.gate.openedAt))} for a
                  decision
                </div>
                {e.gate.comment && (
                  <blockquote className="mt-2 rounded-r-lg border-l-2 border-slate-300 bg-slate-50 py-2 pr-3 pl-3 text-sm whitespace-pre-wrap text-slate-600">
                    {e.gate.comment}
                  </blockquote>
                )}
              </div>
            )}
            {e.kind === "verification" && (
              <details>
                <summary className="cursor-pointer">
                  Verification #{e.v.attempt} <span className="font-mono">{e.v.command}</span>:{" "}
                  <b className={e.v.passed ? "text-emerald-700" : "text-rose-700"}>
                    {e.v.passed ? "passed" : `failed (exit ${e.v.exitCode ?? "—"})`}
                  </b>{" "}
                  <span className="text-xs text-slate-400">
                    in {formatDuration(e.v.durationMs)}
                  </span>
                </summary>
                <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100">
                  {e.v.output || "(no output)"}
                </pre>
              </details>
            )}
          </li>
        ))}
        {detail.item.mergedSha && (
          <li className="text-sm">
            <span className="absolute -left-[7px] mt-1 size-3 rounded-full ring-4 ring-white bg-emerald-600" />
            <div>
              Merged into <span className="font-mono">{detail.item.baseBranch}</span> as{" "}
              <span className="font-mono">{shortSha(detail.item.mergedSha)}</span>
            </div>
          </li>
        )}
      </ol>
    </div>
  );
}
