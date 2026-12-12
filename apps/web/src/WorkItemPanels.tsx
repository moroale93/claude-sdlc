import type { Artifact, Stage, WorkItemDetail, WorkItemDiff } from "@foundry/shared";
import { useEffect, useState } from "react";
import { api } from "./api";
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
      className={`rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ring-1 ${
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
export function DocumentPanel({ detail, stage }: { detail: WorkItemDetail; stage: Stage }) {
  const versions = detail.artifacts.filter((a) => a.stage === stage);
  const [version, setVersion] = useState<number | null>(null);
  useEffect(() => setVersion(null), [stage]);
  const shown = versions.find((a) => a.version === version) ?? versions.at(-1);
  const docStages = STAGES.filter((s) => detail.artifacts.some((a) => a.stage === s.stage));

  if (!shown) {
    return (
      <p className="p-6 text-sm text-zinc-500">
        No {STAGES.find((s) => s.stage === stage)?.artifact || "document"} yet
        {docStages.length > 0 ? ": pick another stage above." : "."}
      </p>
    );
  }
  return (
    <div className="mx-auto max-w-3xl p-6">
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
        <span className="font-mono text-zinc-700">{shown.path}</span>
        <VerdictBadge verdict={shown.verdict} />
        <span>· commit {shortSha(shown.commitSha)}</span>
        <span>· {formatTime(shown.createdAt)}</span>
        {versions.length > 1 && (
          <span className="ml-auto flex items-center gap-1">
            {versions.map((a) => (
              <button
                key={a.version}
                type="button"
                onClick={() => setVersion(a.version)}
                className={`rounded px-2 py-0.5 font-medium ${
                  a.version === shown.version
                    ? "bg-zinc-900 text-white"
                    : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"
                }`}
              >
                v{a.version}
              </button>
            ))}
          </span>
        )}
      </div>
      <article className="rounded-lg bg-white p-6 shadow-sm ring-1 ring-zinc-200">
        <Markdown source={shown.content} />
      </article>
    </div>
  );
}

function diffLineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "text-zinc-500";
  if (line.startsWith("+")) return "bg-emerald-50 text-emerald-900";
  if (line.startsWith("-")) return "bg-rose-50 text-rose-900";
  if (line.startsWith("@@")) return "bg-sky-50 text-sky-800";
  if (line.startsWith("diff --git")) return "mt-3 bg-zinc-100 font-semibold text-zinc-800";
  return "text-zinc-700";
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

  if (error) return <p className="p-6 text-sm text-rose-700">{error}</p>;
  if (!diff) return <p className="p-6 text-sm text-zinc-500">Loading…</p>;
  if (!diff.patch) {
    return (
      <p className="p-6 text-sm text-zinc-500">
        No code changes yet: the implementer works in the Build stage.
      </p>
    );
  }
  return (
    <div className="p-6">
      <pre className="mb-4 overflow-x-auto rounded-md bg-white p-3 font-mono text-xs text-zinc-700 ring-1 ring-zinc-200">
        {diff.stat}
      </pre>
      <div className="overflow-x-auto rounded-md bg-white font-mono text-xs ring-1 ring-zinc-200">
        {diff.patch.split("\n").map((line, i) => (
          <div key={i} className={`whitespace-pre px-3 ${diffLineClass(line)}`}>
            {line || " "}
          </div>
        ))}
      </div>
      {diff.truncated && (
        <p className="mt-2 text-xs text-amber-700">Diff truncated: see the branch for the rest.</p>
      )}
      <p className="mt-2 text-xs text-zinc-400">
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
  reject: "bg-zinc-100 text-zinc-700 ring-zinc-300",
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
    <div className="mx-auto max-w-3xl p-6">
      <p className="mb-4 text-xs text-zinc-500">
        Every row is a commit on <span className="font-mono">{detail.item.branch}</span>. Agents
        author drafts; humans author decisions (<span className="font-mono">Approved-by</span> and{" "}
        <span className="font-mono">Approver-Role</span> trailers).
      </p>
      <ol className="relative space-y-3 border-l border-zinc-200 pl-5">
        <li className="text-sm">
          <span className="absolute -left-1.5 mt-1 size-3 rounded-full bg-zinc-900" />
          <div className="text-xs text-zinc-500">{formatTime(detail.item.createdAt)}</div>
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
              className={`absolute -left-1.5 mt-1 size-3 rounded-full ${
                e.kind === "gate"
                  ? "bg-amber-500"
                  : e.kind === "artifact"
                    ? "bg-sky-500"
                    : "bg-zinc-400"
              }`}
            />
            <div className="text-xs text-zinc-500">{formatTime(e.at)}</div>
            {e.kind === "artifact" && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{runAgent(e.artifact.runId)}</span> committed
                <span className="font-mono">
                  {e.artifact.path.split("/").at(-1)} v{e.artifact.version}
                </span>
                <VerdictBadge verdict={e.artifact.verdict} />
                <span className="font-mono text-xs text-zinc-400">
                  {shortSha(e.artifact.commitSha)}
                </span>
              </div>
            )}
            {e.kind === "gate" && (
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs font-medium ring-1 ${DECISION_STYLE[e.gate.decision]}`}
                  >
                    {DECISION_LABEL[e.gate.decision]}
                  </span>
                  <span>
                    {stageLabel(e.gate.stage)} v{e.gate.artifactVersion} by{" "}
                    <b className="font-medium">{e.gate.approver}</b> as{" "}
                    {ROLE_LABEL[e.gate.role] ?? e.gate.role}
                  </span>
                  <span className="font-mono text-xs text-zinc-400">
                    {shortSha(e.gate.commitSha)}
                  </span>
                </div>
                <div className="text-xs text-zinc-500">
                  waited{" "}
                  {formatDuration(Date.parse(e.gate.decidedAt) - Date.parse(e.gate.openedAt))} for a
                  decision
                </div>
                {e.gate.comment && (
                  <blockquote className="mt-1 border-l-2 border-zinc-300 pl-2 text-zinc-600">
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
                  <span className="text-xs text-zinc-400">in {formatDuration(e.v.durationMs)}</span>
                </summary>
                <pre className="mt-2 max-h-72 overflow-auto rounded bg-zinc-900 p-3 font-mono text-xs text-zinc-100">
                  {e.v.output || "(no output)"}
                </pre>
              </details>
            )}
          </li>
        ))}
        {detail.item.mergedSha && (
          <li className="text-sm">
            <span className="absolute -left-1.5 mt-1 size-3 rounded-full bg-emerald-600" />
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
