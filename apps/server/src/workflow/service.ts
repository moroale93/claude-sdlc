import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  Stage,
  type Artifact,
  type CreateWorkItemRequest,
  type GateDecision,
  type GateRequest,
  type IncidentRequest,
  type RepoList,
  type RestartRequest,
  type Run,
  type WorkItem,
  type WorkItemDetail,
  type WorkItemDiff,
  type WorkItemReplyRequest,
} from "@foundry/shared";
import type { EventBus } from "../bus.js";
import type { RunRepo } from "../db.js";
import * as git from "../git.js";
import { FOUNDRY_IDENTITY, GitError } from "../git.js";
import {
  BadRequestError,
  ConflictError,
  type ResultEvent,
  type RunManager,
} from "../runner/runManager.js";
import {
  answersPrompt,
  artifactPath,
  changesPrompt,
  deriveTitle,
  docDir,
  DOCUMENT_STAGES,
  MAX_AUTO_REWORK,
  parseStageOutput,
  pullRequestBody,
  reviewFeedback,
  reworkPrompt,
  slugify,
  STAGE_DEFS,
  STAGE_OUTPUT_SCHEMA,
  stageDef,
  stagePrompt,
  type AgentStage,
  type PromptContext,
  type StageDef,
} from "./stages.js";
import { listRepos, resolveRepoTarget } from "./repos.js";
import type { WorkItemPatch, WorkItemStore } from "./store.js";
import { loadVerifyConfig, runCommand } from "./verify.js";

export class NotFoundError extends Error {}

export interface WorkflowDeps {
  store: WorkItemStore;
  runs: RunRepo;
  manager: RunManager;
  bus: EventBus;
  /** Where work-item worktrees are created. */
  worktreesDir: string;
  /** Where new repositories are created, and where bare repository names are looked up. */
  projectsDir: string;
  now?: () => string;
  /** Injectable for tests. */
  runCommand?: typeof runCommand;
  loadVerifyConfig?: typeof loadVerifyConfig;
  hasGh?: typeof git.hasGh;
  log?: (message: string, err?: unknown) => void;
}

/**
 * The AI-native SDLC loop for one work item, on its own branch and worktree:
 *
 *   intent ─gate─▶ spec ─gate─▶ plan ─gate─▶ build ─▶ test ─gate─▶ review ─gate─▶ done ─▶ merge
 *                                              ▲        │ fails       │ changes
 *                                              └────────┴─────────────┘
 *
 * Every artifact is committed on the item's branch by Foundry (author: the agent); every gate
 * decision is a commit authored by the human with Approved-by / Approver-Role trailers, so the
 * branch history is the audit trail. Agents never approve their own work.
 */
export class WorkflowService {
  /** Items with a human action in progress: protects against double submits. */
  private readonly busy = new Set<string>();
  /** Background work outside the run manager (verification commands, post-run handling). */
  private readonly tasks = new Set<Promise<void>>();
  /** Items whose verification command is running: it can't be stopped, so delete waits. */
  private readonly testing = new Set<string>();
  /** Runs stopped by a restart or delete: their late result must not touch the item. */
  private readonly superseded = new Set<string>();
  private readonly now: () => string;
  private readonly runCommand: typeof runCommand;
  private readonly loadVerifyConfig: typeof loadVerifyConfig;

  constructor(private readonly deps: WorkflowDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
    this.runCommand = deps.runCommand ?? runCommand;
    this.loadVerifyConfig = deps.loadVerifyConfig ?? loadVerifyConfig;
    deps.manager.onFinished((run, result) => this.onRunFinished(run, result));
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  list(): WorkItem[] {
    return this.deps.store.list();
  }

  detail(id: string): WorkItemDetail {
    const item = this.require(id);
    return {
      item,
      runs: this.deps.runs.listRunsForWorkItem(id),
      artifacts: this.deps.store.listArtifacts(id),
      gates: this.deps.store.listGates(id),
      verifications: this.deps.store.listVerifications(id),
      children: this.deps.store.listChildren(id),
    };
  }

  /** Repositories to offer for a new work item. */
  async repos(): Promise<RepoList> {
    return listRepos(this.deps.projectsDir, this.deps.store.repoUsage());
  }

  async diff(id: string): Promise<WorkItemDiff> {
    const item = this.require(id);
    return git.diff(item.worktreePath, item.baseSha);
  }

  /** Waits for every run and background task (tests, shutdown). */
  async idle(): Promise<void> {
    for (;;) {
      await this.deps.manager.idle();
      if (this.tasks.size === 0) return;
      await Promise.all([...this.tasks]);
    }
  }

  // ─── Human actions ────────────────────────────────────────────────────────

  async create(req: CreateWorkItemRequest): Promise<WorkItem> {
    const parent = req.parentId ? this.require(req.parentId) : undefined;
    const title = req.title ?? deriveTitle(req.idea);
    const target = await resolveRepoTarget(req.repo, this.deps.projectsDir, title);
    let repo: string;
    if (target.kind === "new") {
      try {
        await git.initRepo(target.dir, [{ path: "README.md", content: `# ${title}\n` }], title);
      } catch (err) {
        throw new BadRequestError(
          `Could not create a repository at ${target.dir}: ${errorMessage(err)}`,
        );
      }
      repo = target.dir;
    } else {
      try {
        repo = await git.repoRoot(target.dir);
      } catch (err) {
        throw new BadRequestError(errorMessage(err));
      }
    }
    // A repository created for this item goes away again if the item can't be started.
    const discardNewRepo = async () => {
      if (target.kind === "new") await fs.rm(target.dir, { recursive: true, force: true });
    };
    const base = await git.head(repo).catch(async () => {
      await discardNewRepo();
      throw new BadRequestError(`The repository has no commits yet: ${repo}`);
    });

    let slug = slugify(req.title ?? req.idea);
    while (this.deps.store.slugExists(slug) || (await git.branchExists(repo, `foundry/${slug}`))) {
      slug = slugify(req.title ?? req.idea);
    }
    const branch = `foundry/${slug}`;
    const worktreePath = path.join(this.deps.worktreesDir, `${path.basename(repo)}-${slug}`);
    try {
      await git.addWorktree(repo, worktreePath, branch);
    } catch (err) {
      await discardNewRepo();
      throw new BadRequestError(errorMessage(err));
    }

    const at = this.now();
    let item: WorkItem;
    try {
      item = this.deps.store.insert({
        id: randomUUID(),
        slug,
        title,
        idea: req.idea,
        repoPath: repo,
        worktreePath,
        branch,
        baseBranch: base.branch,
        baseSha: base.sha,
        parentId: parent?.id ?? null,
        stage: "intent",
        status: "drafting",
        pendingQuestions: [],
        error: null,
        createdAt: at,
        updatedAt: at,
        stageEnteredAt: at,
        buildAttempts: 0,
        mergedSha: null,
        prUrl: null,
      });
    } catch (err) {
      // Do not leave an orphan branch behind when the item cannot be recorded.
      await git.removeWorktree(repo, worktreePath, branch);
      await discardNewRepo();
      throw err;
    }
    this.startStage(item, "intent", {
      titleGiven: Boolean(req.title),
      newRepo: target.kind === "new",
    });
    return this.publish(item.id);
  }

  /**
   * Deletes a work item: stops its agent if one is running, removes its worktree and branch,
   * and its records (runs, documents, gates). Merged commits stay in the repository; the
   * repository itself is never deleted, even one Foundry created for the item.
   */
  async delete(id: string): Promise<void> {
    return this.exclusive(id, async () => {
      const item = this.require(id);
      if (this.testing.has(id)) {
        throw new ConflictError("The verification command is running: delete when it finishes");
      }
      await this.stopRuns(id);
      await git.removeWorktree(item.repoPath, item.worktreePath, item.branch);
      this.deps.store.delete(id);
      this.deps.bus.publish({ type: "workItemDeleted", id });
    });
  }

  /** Maintain: an incident on shipped work becomes a new work item, linked to this one. */
  async incident(id: string, req: IncidentRequest): Promise<WorkItem> {
    const parent = this.require(id);
    if (parent.status !== "done" && parent.status !== "merged") {
      throw new ConflictError("Incidents can be filed on approved or merged work items");
    }
    return this.create({
      // The description leads, so the derived title says what broke.
      idea: `${req.description}\n\n(Incident on the shipped work item "${parent.title}".)`,
      repo: parent.repoPath,
      title: req.title,
      parentId: parent.id,
    });
  }

  /**
   * Starts the work item over from `stage`: stops its agent, moves the branch back to where the
   * stage began (dropping the documents, code and approvals of that stage and every later one),
   * records the decision as a commit by the human, and runs the stage again in a fresh session.
   */
  async restart(id: string, req: RestartRequest): Promise<WorkItem> {
    return this.exclusive(id, async () => {
      const item = this.require(id);
      if (item.status === "merged") {
        throw new ConflictError("Merged work can't be restarted: report an incident instead");
      }
      if (item.prUrl) {
        throw new ConflictError(
          "A pull request is open for this branch: restarting would rewrite what was pushed",
        );
      }
      const target = req.stage;
      const order = Stage.options;
      if (order.indexOf(target) > order.indexOf(item.stage)) {
        throw new BadRequestError("Restart from the current stage or an earlier one");
      }
      if (this.testing.has(id)) {
        throw new ConflictError("The verification command is running: restart when it finishes");
      }
      const def = this.requireDef({ stage: target });
      const discarded = order.slice(order.indexOf(target)).filter((s) => s !== "done");
      const from = this.stageStart(item, target);

      await this.stopRuns(id);
      const oldHead = (await git.head(item.worktreePath)).sha;
      await git.resetHard(item.worktreePath, from);
      const human = await git.userIdentity(item.repoPath);
      const comment = req.comment?.trim() || "";
      await git.commitEmpty(item.worktreePath, {
        message: [`foundry(${target}): restarted from ${def.label}`, comment]
          .filter(Boolean)
          .join("\n\n"),
        author: human,
        trailers: {
          "Restarted-by": `${human.name} <${human.email}>`,
          "Foundry-Work-Item": item.slug,
          "Foundry-Restart-From": target,
          "Foundry-Discarded": `${oldHead.slice(0, 12)} (${discarded.join(", ")})`,
        },
      });
      this.deps.store.discardStages(id, discarded);

      const updated = this.update(id, {
        stage: target,
        status: "drafting",
        error: null,
        pendingQuestions: [],
        stageEnteredAt: this.now(),
        ...(order.indexOf(target) <= order.indexOf("build") && { buildAttempts: 0 }),
      });
      this.startStage(updated, target, { titleGiven: true });
      return this.publish(id);
    });
  }

  /** Answer the agent's questions: resumes the same session. */
  /**
   * Answers the agent's questions and resumes its session. `answers` pairs with the pending
   * questions by position; a plain string is a free-form reply.
   */
  async reply(id: string, input: string | WorkItemReplyRequest): Promise<WorkItem> {
    return this.exclusive(id, async () => {
      const item = this.require(id);
      if (item.status !== "needs_input") {
        throw new ConflictError(`Work item is ${item.status}, not waiting for input`);
      }
      const req = typeof input === "string" ? { message: input } : input;
      const answers = req.answers ?? [];
      if (answers.length > 0 && answers.length !== item.pendingQuestions.length) {
        throw new BadRequestError(
          `Expected ${item.pendingQuestions.length} answers, one per question, got ${answers.length}`,
        );
      }
      if (![...answers, req.message ?? ""].some((s) => s.trim())) {
        throw new BadRequestError("Answer at least one question");
      }
      const prompt = answersPrompt(item.pendingQuestions, answers, req.message);
      const def = this.requireDef(item);
      this.update(item.id, { status: "drafting", pendingQuestions: [], error: null });
      this.continueSession(item, def, prompt);
      return this.publish(item.id);
    });
  }

  async gate(id: string, req: GateRequest): Promise<WorkItem> {
    return this.exclusive(id, async () => {
      const item = this.require(id);
      if (item.status !== "awaiting_approval") {
        throw new ConflictError(`Work item is ${item.status}, no gate is open`);
      }
      const def = this.requireDef(item);
      if (!def.role) throw new ConflictError(`Stage ${def.stage} has no gate`);
      const artifact = this.deps.store.latestArtifact(item.id, def.stage);
      if (!artifact) throw new ConflictError("No draft to decide on");
      // The general comment and the comments on passages are recorded and sent as one text.
      const typed = reviewFeedback(req.comment, req.annotations);
      // A failed test or review report already says what to fix: sending the work back to
      // Build needs no comment of its own.
      const sendsFindings =
        req.decision === "changes" &&
        !DOCUMENT_STAGES.includes(def.stage) &&
        artifact.verdict === "fail";
      const comment =
        typed ?? (sendsFindings ? `Sent back to Build to fix the findings in ${def.file}.` : null);
      if (req.decision !== "accept" && !comment) {
        throw new BadRequestError("A comment is required to request changes or reject");
      }

      const human = await git.userIdentity(item.repoPath);
      const who = `${human.name} <${human.email}>`;
      const verb = { accept: "accepted", changes: "changes requested on", reject: "rejected" }[
        req.decision
      ];
      const trailerKey = { accept: "Approved-by", changes: "Requested-by", reject: "Rejected-by" }[
        req.decision
      ];
      const commitSha = await git.commitEmpty(item.worktreePath, {
        message: [`foundry(${def.stage}): ${verb} ${def.file} v${artifact.version}`, comment ?? ""]
          .filter(Boolean)
          .join("\n\n"),
        author: human,
        trailers: {
          [trailerKey]: who,
          "Approver-Role": def.role,
          "Foundry-Work-Item": item.slug,
          "Foundry-Artifact": `${artifact.path}@${artifact.commitSha.slice(0, 12)}`,
        },
      });

      const decidedAt = this.now();
      const gate: GateDecision = {
        workItemId: item.id,
        stage: def.stage,
        artifactVersion: artifact.version,
        decision: req.decision,
        role: def.role,
        approver: who,
        comment,
        commitSha,
        openedAt: artifact.createdAt,
        decidedAt,
      };
      this.deps.store.addGate(gate);

      if (req.decision === "reject") {
        this.update(item.id, { status: "rejected" });
      } else if (req.decision === "changes") {
        if (DOCUMENT_STAGES.includes(def.stage)) {
          this.update(item.id, { status: "drafting", error: null });
          this.continueSession(item, def, changesPrompt(def, artifact.version, comment!));
        } else {
          this.rework(
            item,
            `The ${def.role} requested changes after reading ${def.file}`,
            sendsFindings ? withFindings(typed, def.file, artifact.content) : comment!,
          );
        }
      } else if (def.next === "done") {
        this.update(item.id, { stage: "done", status: "done", stageEnteredAt: decidedAt });
      } else {
        const next = this.update(item.id, {
          stage: def.next,
          status: "drafting",
          stageEnteredAt: decidedAt,
          error: null,
        });
        this.startStage(next, def.next as AgentStage, { titleGiven: true });
      }
      return this.publish(item.id);
    });
  }

  /** Restart the current stage after a failed or stopped run (fresh session). */
  async retry(id: string): Promise<WorkItem> {
    return this.exclusive(id, async () => {
      const item = this.require(id);
      if (item.status !== "failed") throw new ConflictError(`Work item is ${item.status}`);
      const def = this.requireDef(item);
      const updated = this.update(item.id, { status: "drafting", error: null });
      this.startStage(updated, def.stage, {
        titleGiven: updated.title !== deriveTitle(updated.idea),
      });
      return this.publish(item.id);
    });
  }

  /** Merges the approved branch into the branch it started from, in the main checkout. */
  async merge(id: string): Promise<WorkItem> {
    return this.exclusive(id, async () => {
      const item = this.require(id);
      if (item.status !== "done") {
        throw new ConflictError("Only work approved by the code owner can be merged");
      }
      if (item.baseBranch === "HEAD") {
        throw new ConflictError("The work item started from a detached HEAD: merge it by hand");
      }
      const human = await git.userIdentity(item.repoPath);
      let sha: string;
      try {
        sha = await git.mergeBranch(item.repoPath, item.branch, item.baseBranch, {
          message: `Merge ${item.branch}: ${item.title}`,
          author: human,
          trailers: {
            "Approved-by": `${human.name} <${human.email}>`,
            "Foundry-Work-Item": item.slug,
          },
        });
      } catch (err) {
        throw new ConflictError(errorMessage(err));
      }
      this.update(item.id, { status: "merged", mergedSha: sha });
      return this.publish(item.id);
    });
  }

  /** Pushes the branch and opens a GitHub pull request (needs `gh` and an `origin` remote). */
  async pullRequest(id: string): Promise<WorkItem> {
    return this.exclusive(id, async () => {
      const item = this.require(id);
      if (item.status !== "done") {
        throw new ConflictError("Open a pull request once the code owner approved the work");
      }
      if (item.prUrl) return item;
      if (!(await (this.deps.hasGh ?? git.hasGh)())) {
        throw new BadRequestError("The GitHub CLI (gh) is not installed: merge locally instead");
      }
      const body = await fs
        .readFile(path.join(item.worktreePath, docDir(item.slug), "pr.md"), "utf8")
        .catch(() => item.title);
      try {
        const url = await git.openPullRequest(
          item.worktreePath,
          item.branch,
          item.baseBranch,
          item.title,
          body,
        );
        this.update(item.id, { prUrl: url });
      } catch (err) {
        throw new ConflictError(errorMessage(err));
      }
      return this.publish(item.id);
    });
  }

  /** At startup nothing is running: items that were mid-stage become failed (retryable). */
  recoverInterrupted(): number {
    let count = 0;
    for (const item of this.deps.store.list(10_000)) {
      if (item.status === "drafting") {
        this.update(item.id, { status: "failed", error: "Interrupted by a server restart" });
        count++;
      }
    }
    return count;
  }

  // ─── Stage machine ────────────────────────────────────────────────────────

  private startStage(item: WorkItem, stage: AgentStage, ctx: Omit<PromptContext, "item">): void {
    if (stage === "test") {
      this.track(this.runTest(item.id));
      return;
    }
    const def = this.requireDef({ ...item, stage });
    const fullCtx: PromptContext = { ...ctx, item };
    if (stage === "intent" && item.parentId) fullCtx.parentDocs = this.parentDocs(item.parentId);
    this.deps.manager.create(
      { agent: def.agent, prompt: stagePrompt(stage, fullCtx), cwd: item.worktreePath },
      { workItemId: item.id, stage, outputSchema: STAGE_OUTPUT_SCHEMA },
    );
  }

  /** Follow-up turn in the stage's last session (answers, requested changes). */
  private continueSession(item: WorkItem, def: StageDef, prompt: string): void {
    const parent = this.lastSessionRun(item.id, def.stage);
    this.deps.manager.create(
      { agent: def.agent, prompt, cwd: item.worktreePath },
      {
        workItemId: item.id,
        stage: def.stage,
        parentRunId: parent?.id,
        resume: parent?.sessionId ?? undefined,
        outputSchema: STAGE_OUTPUT_SCHEMA,
      },
    );
  }

  /** Sends the work back to the implementer with the feedback that triggered it. */
  private rework(item: WorkItem, source: string, feedback: string): void {
    const updated = this.update(item.id, {
      stage: "build",
      status: "drafting",
      error: null,
      buildAttempts: item.buildAttempts + 1,
      stageEnteredAt: this.now(),
    });
    this.continueSession(
      updated,
      this.requireDef(updated),
      reworkPrompt(updated, source, feedback),
    );
    this.publish(item.id);
  }

  /** Test stage: the repository's verification command, then the verifier agent. */
  private async runTest(id: string): Promise<void> {
    this.testing.add(id);
    try {
      await this.verifyAndReview(id);
    } finally {
      this.testing.delete(id);
    }
  }

  private async verifyAndReview(id: string): Promise<void> {
    const item = this.require(id);
    try {
      const cfg = await this.loadVerifyConfig(item.repoPath, item.baseSha);
      let verification: PromptContext["verification"];
      if (cfg) {
        const previous = this.deps.store.listVerifications(item.id);
        if (cfg.setup && previous.length === 0) {
          const setup = await this.runCommand(cfg.setup, item.worktreePath, cfg.timeoutSec);
          if (setup.exitCode !== 0) {
            this.fail(item.id, `Setup command \`${cfg.setup}\` failed:\n${setup.output}`);
            return;
          }
        }
        const r = await this.runCommand(cfg.verify, item.worktreePath, cfg.timeoutSec);
        const passed = r.exitCode === 0;
        this.deps.store.addVerification({
          workItemId: item.id,
          attempt: previous.length + 1,
          command: cfg.verify,
          exitCode: r.exitCode,
          passed,
          output: r.output,
          durationMs: r.durationMs,
          createdAt: this.now(),
        });
        const current = this.require(id);
        if (current.stage !== "test" || current.status !== "drafting") return;
        if (!passed && current.buildAttempts < MAX_AUTO_REWORK) {
          this.rework(
            current,
            `The verification command \`${cfg.verify}\` failed (exit code ${r.exitCode ?? "none"})`,
            r.output,
          );
          return;
        }
        verification = { command: cfg.verify, exitCode: r.exitCode, passed, output: r.output };
      }
      const def = this.requireDef(item);
      this.deps.manager.create(
        {
          agent: def.agent,
          prompt: stagePrompt("test", { item, titleGiven: true, verification }),
          cwd: item.worktreePath,
        },
        { workItemId: item.id, stage: "test", outputSchema: STAGE_OUTPUT_SCHEMA },
      );
      this.publish(item.id);
    } catch (err) {
      this.fail(item.id, `Verification failed to run: ${errorMessage(err)}`);
    }
  }

  private async onRunFinished(run: Run, result: ResultEvent | undefined): Promise<void> {
    if (!run.workItemId || this.superseded.has(run.id)) return;
    const item = this.deps.store.get(run.workItemId);
    // Ignore stale runs (the item moved on, or another run is in charge).
    if (!item || item.stage !== run.stage || item.status !== "drafting") return;
    const def = this.requireDef(item);

    if (run.status !== "succeeded") {
      this.fail(
        item.id,
        run.status === "stopped" ? "The agent was stopped" : (run.error ?? "Run failed"),
      );
      return;
    }
    const parsed = parseStageOutput(result);
    if (!parsed.ok) {
      this.fail(item.id, parsed.reason);
      return;
    }
    const { output } = parsed;
    if (output.status === "questions" && output.questions.length > 0) {
      this.update(item.id, { status: "needs_input", pendingQuestions: output.questions });
      this.publish(item.id);
      return;
    }
    if (!output.document.trim()) {
      this.fail(item.id, "The agent returned an empty document");
      return;
    }

    const document = ensureNewline(
      output.concerns.length ? withConcerns(output.document, output.concerns) : output.document,
    );
    const version = (this.deps.store.latestArtifact(item.id, def.stage)?.version ?? 0) + 1;
    const relPath = artifactPath(item.slug, def);
    const title =
      def.stage === "intent" && output.title?.trim() && item.title === deriveTitle(item.idea)
        ? output.title.trim().slice(0, 120)
        : item.title;
    const commit: git.CommitOptions = {
      message: `foundry(${def.stage}): ${def.file} v${version} — ${title}`,
      author: { name: `${FOUNDRY_IDENTITY.name} (${run.agent})`, email: FOUNDRY_IDENTITY.email },
      trailers: {
        "Foundry-Work-Item": item.slug,
        "Foundry-Stage": def.stage,
        "Foundry-Agent": run.agent,
        "Foundry-Run": run.id,
        ...(run.sessionId && { "Foundry-Session": run.sessionId }),
        ...(output.verdict !== "none" && { "Foundry-Verdict": output.verdict }),
      },
    };

    let commitSha: string;
    try {
      if (def.stage === "build") {
        // The implementer's code changes and its notes land in one commit.
        await fs.mkdir(path.join(item.worktreePath, docDir(item.slug)), { recursive: true });
        await fs.writeFile(path.join(item.worktreePath, relPath), document);
        commitSha =
          (await git.commitAll(item.worktreePath, commit)) ??
          (await git.head(item.worktreePath)).sha;
      } else if (def.stage === "review") {
        const pr = await this.pullRequestDoc(item, output.verdict);
        commitSha = await git.commitFiles(
          item.worktreePath,
          [
            { path: relPath, content: document },
            { path: `${docDir(item.slug)}/pr.md`, content: pr },
          ],
          commit,
        );
      } else {
        commitSha = await git.commitFile(item.worktreePath, relPath, document, commit);
      }
    } catch (err) {
      this.fail(item.id, `Could not commit ${relPath}: ${errorMessage(err)}`);
      return;
    }

    const artifact: Artifact = {
      workItemId: item.id,
      stage: def.stage,
      version,
      path: relPath,
      content: document,
      commitSha,
      runId: run.id,
      verdict: output.verdict,
      createdAt: this.now(),
    };
    this.deps.store.addArtifact(artifact);

    if (def.stage === "build") {
      const next = this.update(item.id, {
        stage: "test",
        status: "drafting",
        pendingQuestions: [],
        stageEnteredAt: this.now(),
      });
      this.publish(item.id);
      this.startStage(next, "test", { titleGiven: true });
      return;
    }
    // A failed test report or review goes straight back to the implementer, within the budget
    // of automatic rework the two stages share; past it, a human decides at the gate.
    if (
      (def.stage === "test" || def.stage === "review") &&
      output.verdict === "fail" &&
      item.buildAttempts < MAX_AUTO_REWORK
    ) {
      this.rework(
        item,
        def.stage === "test"
          ? "The verifier's test report says the change is not ready"
          : "The reviewer's review found problems that must be fixed before merge",
        document,
      );
      return;
    }
    this.update(item.id, { status: "awaiting_approval", pendingQuestions: [], title });
    this.publish(item.id);
  }

  private async pullRequestDoc(item: WorkItem, reviewVerdict: string): Promise<string> {
    const { stat } = await git.diff(item.worktreePath, item.baseSha);
    const last = this.deps.store.listVerifications(item.id).at(-1);
    return pullRequestBody({
      item,
      stat,
      verification: last ? { command: last.command, passed: last.passed } : null,
      testVerdict: this.deps.store.latestArtifact(item.id, "test")?.verdict ?? "none",
      reviewVerdict,
    });
  }

  /**
   * The commit where `stage` began on the item's branch: the base commit for intent, the
   * acceptance of the previous stage, or the build commit for test (build has no gate).
   */
  private stageStart(item: WorkItem, stage: AgentStage): string {
    if (stage === "intent") return item.baseSha;
    const order = Stage.options;
    const prev = order[order.indexOf(stage) - 1] as AgentStage;
    if (STAGE_DEFS[prev].role) {
      const accepted = this.deps.store
        .listGates(item.id)
        .filter((g) => g.stage === prev && g.decision === "accept")
        .at(-1);
      if (!accepted) {
        throw new ConflictError(`No accepted ${STAGE_DEFS[prev].file} to restart from`);
      }
      return accepted.commitSha;
    }
    const last = this.deps.store.latestArtifact(item.id, prev);
    if (!last) throw new ConflictError(`No ${STAGE_DEFS[prev].file} to restart from`);
    return last.commitSha;
  }

  /** Stops the item's queued and running agents and waits until they have ended. */
  private async stopRuns(id: string): Promise<void> {
    const active = this.deps.runs
      .listRunsForWorkItem(id)
      .filter((r) => this.deps.manager.isActive(r.id));
    for (const run of active) {
      this.superseded.add(run.id);
      this.deps.manager.stop(run.id);
    }
    for (let waited = 0; active.some((r) => this.deps.manager.isActive(r.id)); waited += 50) {
      if (waited >= STOP_TIMEOUT_MS) {
        throw new ConflictError("The agent did not stop in time: try again in a moment");
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  private parentDocs(parentId: string): PromptContext["parentDocs"] {
    const parent = this.deps.store.get(parentId);
    if (!parent) return undefined;
    return {
      title: parent.title,
      branch: parent.branch,
      intent: this.deps.store.latestArtifact(parentId, "intent")?.content,
      spec: this.deps.store.latestArtifact(parentId, "spec")?.content,
      architecture: this.deps.store.latestArtifact(parentId, "architecture")?.content,
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Most recent run of `stage` that has a session to resume. */
  private lastSessionRun(itemId: string, stage: AgentStage): Run | undefined {
    return this.deps.runs
      .listRunsForWorkItem(itemId)
      .filter((r) => r.stage === stage && r.sessionId)
      .at(-1);
  }

  private fail(id: string, error: string): void {
    this.update(id, { status: "failed", error });
    this.publish(id);
  }

  private update(id: string, patch: WorkItemPatch): WorkItem {
    return this.deps.store.update(id, patch, this.now());
  }

  private publish(id: string): WorkItem {
    const item = this.require(id);
    this.deps.bus.publish({ type: "workItem", item });
    return item;
  }

  private require(id: string): WorkItem {
    const item = this.deps.store.get(id);
    if (!item) throw new NotFoundError(`Work item not found: ${id}`);
    return item;
  }

  private requireDef(item: Pick<WorkItem, "stage">): StageDef {
    const def = stageDef(item.stage);
    if (!def) throw new ConflictError("The work item is done: no agent works on it");
    return def;
  }

  private track(task: Promise<void>): void {
    const tracked: Promise<void> = task
      .catch((err) => this.deps.log?.("workflow task failed", err))
      .finally(() => this.tasks.delete(tracked));
    this.tasks.add(tracked);
  }

  private async exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(id))
      throw new ConflictError("Another action on this work item is in progress");
    this.busy.add(id);
    try {
      return await fn();
    } finally {
      this.busy.delete(id);
    }
  }
}

/** How long delete waits for a stopped agent to finish. */
const STOP_TIMEOUT_MS = 10_000;

const errorMessage = (err: unknown) =>
  err instanceof GitError || err instanceof Error ? err.message : String(err);

const ensureNewline = (text: string) => (text.endsWith("\n") ? text : `${text}\n`);

/** Appends the agent's flagged concerns so the reviewer sees them in the committed document. */
function withConcerns(document: string, concerns: string[]): string {
  if (/^##\s+areas of concern/im.test(document)) return document;
  return `${document.trimEnd()}\n\n## Areas of concern\n\n${concerns.map((c) => `- ${c}`).join("\n")}\n`;
}

/** Feedback for the implementer: the human's own words, if any, then the failed report. */
function withFindings(comment: string | null, file: string, report: string): string {
  return [comment, `Findings in ${file}:\n\n${report.trim()}`].filter(Boolean).join("\n\n");
}
