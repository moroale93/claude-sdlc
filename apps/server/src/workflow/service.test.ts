import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentEvent, StageOutput, WorkItem } from "@foundry/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "../bus.js";
import { openDatabase, SqliteRunRepo } from "../db.js";
import { log } from "../git.js";
import type { AgentExecutor, ExecuteParams, LoadedAgent } from "../runner/executor.js";
import { RunManager } from "../runner/runManager.js";
import { makeRepo } from "../testRepo.js";
import { computeMetrics } from "./metrics.js";
import { WorkflowService, type WorkflowDeps } from "./service.js";
import { WorkItemStore } from "./store.js";

const AGENTS = [
  "intake",
  "designer",
  "architect",
  "planner",
  "implementer",
  "verifier",
  "reviewer",
];
const agents = new Map<string, LoadedAgent>(
  AGENTS.map((name) => [
    name,
    {
      name,
      description: name,
      tools: ["Read"],
      maxTurns: 5,
      maxBudgetUsd: 1,
      systemPrompt: "",
      file: `/x/${name}.md`,
    },
  ]),
);

type Reply = Partial<StageOutput> | Error;
type Script = (p: ExecuteParams, call: number) => Reply | Promise<Reply>;

/** Fake executor driven by a per-agent script; keeps one session per agent. */
class ScriptedExecutor implements AgentExecutor {
  readonly calls: ExecuteParams[] = [];
  constructor(private readonly scripts: Record<string, Script>) {}

  async execute(p: ExecuteParams, emit: (e: AgentEvent) => void): Promise<void> {
    this.calls.push(p);
    const n = this.calls.filter((c) => c.agent.name === p.agent.name).length;
    emit({
      kind: "init",
      sessionId: p.resume ?? `session-${p.agent.name}-${n}`,
      model: "fake",
      tools: [],
      cwd: p.cwd,
    });
    const script = this.scripts[p.agent.name];
    const out = script ? await script(p, n) : {};
    if (out instanceof Error) throw out;
    emit({
      kind: "result",
      subtype: "success",
      isError: false,
      text: null,
      structuredOutput: {
        status: "draft",
        questions: [],
        document: `# ${p.agent.name} document ${n}`,
        title: "",
        concerns: [],
        verdict: "none",
        ...out,
      },
      costUsd: 0.25,
      numTurns: 1,
      durationMs: 5,
      inputTokens: 10,
      outputTokens: 5,
      errors: [],
    });
  }
}

const writeFeature = (p: ExecuteParams) =>
  fs.writeFileSync(path.join(p.cwd, "src", "feature.js"), "export const feature = true;\n");

const happyScripts: Record<string, Script> = {
  intake: (_p, n) =>
    n === 1
      ? { status: "questions", questions: ["Who uses it?"] }
      : { document: "# Intent\n\n## Problem\nNo feature.", title: "Add the feature" },
  implementer: (p) => {
    writeFeature(p);
    return { document: "# Build notes\n\nAdded src/feature.js" };
  },
  verifier: () => ({ document: "# Test report\n\nPASS", verdict: "pass" }),
  reviewer: () => ({ document: "# Review\n\nLooks good", verdict: "pass" }),
};

const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

describe("WorkflowService", () => {
  let repoDir: string;
  let worktreesDir: string;
  let projectsDir: string;
  let store: WorkItemStore;
  let runs: SqliteRunRepo;
  let manager: RunManager;
  let workflow: WorkflowService;
  let executor: ScriptedExecutor;
  let published: WorkItem[];
  let deleted: string[];

  const setup = (scripts: Record<string, Script>, extra: Partial<WorkflowDeps> = {}) => {
    const db = openDatabase(":memory:");
    runs = new SqliteRunRepo(db);
    store = new WorkItemStore(db);
    const bus = new EventBus();
    published = [];
    deleted = [];
    bus.subscribe((m) => {
      if (m.type === "workItem") published.push(m.item);
      if (m.type === "workItemDeleted") deleted.push(m.id);
    });
    executor = new ScriptedExecutor(scripts);
    manager = new RunManager({
      repo: runs,
      bus,
      executor,
      loadAgents: () => agents,
      maxConcurrent: 2,
    });
    workflow = new WorkflowService({
      store,
      runs,
      manager,
      bus,
      worktreesDir,
      projectsDir,
      ...extra,
    });
  };

  /** Performs an action and waits until the pipeline settles. */
  const act = async <T>(fn: () => Promise<T>): Promise<T> => {
    const out = await fn();
    await workflow.idle();
    return out;
  };
  const item = (id: string) => workflow.detail(id).item;

  beforeEach(() => {
    repoDir = makeRepo();
    // Verification: the implementer must have created src/feature.js.
    fs.writeFileSync(
      path.join(repoDir, "foundry.json"),
      JSON.stringify({ verify: "test -f src/feature.js && echo verified" }),
    );
    execFileSync("git", ["add", "foundry.json"], { cwd: repoDir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-qm", "foundry config"], {
      cwd: repoDir,
    });
    worktreesDir = fs.mkdtempSync(path.join(os.tmpdir(), "foundry-wts-"));
    projectsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "foundry-projects-")));
  });

  afterEach(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(worktreesDir, { recursive: true, force: true });
    fs.rmSync(projectsDir, { recursive: true, force: true });
  });

  it("walks a work item from idea to merge, with every artifact and approval in git", async () => {
    setup(happyScripts);
    const created = await act(() =>
      workflow.create({ idea: "We need a feature flag", repo: path.join(repoDir, "src") }),
    );
    expect(created.branch).toMatch(/^foundry\/we-need-a-feature-flag-[0-9a-f]{4}$/);
    expect(created.baseBranch).toBe("main");

    // Intake asks first; the reply resumes the same session.
    let current = item(created.id);
    expect(current.status).toBe("needs_input");
    expect(current.pendingQuestions).toEqual(["Who uses it?"]);
    await act(() => workflow.reply(created.id, "Admins"));
    expect(executor.calls.at(-1)).toMatchObject({ prompt: "Admins", resume: "session-intake-1" });
    current = item(created.id);
    expect(current).toMatchObject({
      stage: "intent",
      status: "awaiting_approval",
      title: "Add the feature",
    });
    expect(
      fs.readFileSync(path.join(current.worktreePath, `intent/${current.slug}/intent.md`), "utf8"),
    ).toContain("## Problem");

    // intent → spec → architecture → plan → build → test (automatic) → tech-lead gate
    await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id)).toMatchObject({ stage: "spec", status: "awaiting_approval" });
    expect(executor.calls.at(-1)?.agent.name).toBe("designer");
    await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id)).toMatchObject({ stage: "architecture", status: "awaiting_approval" });
    expect(executor.calls.at(-1)).toMatchObject({ agent: { name: "architect" } });
    expect(executor.calls.at(-1)?.prompt).toContain("/spec.md");
    expect(
      fs.readFileSync(
        path.join(current.worktreePath, `intent/${current.slug}/architecture.md`),
        "utf8",
      ),
    ).toContain("architect document");
    await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id)).toMatchObject({ stage: "plan", status: "awaiting_approval" });
    expect(executor.calls.at(-1)?.prompt).toContain("/architecture.md");
    await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id)).toMatchObject({ stage: "test", status: "awaiting_approval" });

    const detail = workflow.detail(created.id);
    expect(detail.verifications).toHaveLength(1);
    expect(detail.verifications[0]).toMatchObject({ passed: true, exitCode: 0 });
    expect(detail.verifications[0]?.output).toContain("verified");
    // The verifier saw the verification result in its prompt.
    expect(executor.calls.find((c) => c.agent.name === "verifier")?.prompt).toContain(
      "exit code 0 (passed)",
    );

    const diff = await workflow.diff(created.id);
    expect(diff.stat).toContain("src/feature.js");
    expect(diff.patch).not.toContain("intent/");

    await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id)).toMatchObject({ stage: "review", status: "awaiting_approval" });
    expect(
      fs.readFileSync(path.join(current.worktreePath, `intent/${current.slug}/pr.md`), "utf8"),
    ).toContain("src/feature.js");
    await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id)).toMatchObject({ stage: "done", status: "done" });

    const final = workflow.detail(created.id);
    expect(final.artifacts.map((a) => `${a.stage}@${a.version}:${a.verdict}`)).toEqual([
      "intent@1:none",
      "spec@1:none",
      "architecture@1:none",
      "plan@1:none",
      "build@1:none",
      "test@1:pass",
      "review@1:pass",
    ]);
    expect(final.gates.map((g) => `${g.stage}:${g.role}`)).toEqual([
      "intent:product-owner",
      "spec:product-owner",
      "architecture:tech-lead",
      "plan:engineer",
      "test:tech-lead",
      "review:code-owner",
    ]);

    // The branch is the audit trail: agent drafts and human approvals, with trailers.
    const history = await log(current.worktreePath, 20);
    expect(history).toContain("Agent Foundry (implementer) <foundry@localhost>");
    expect(history).toContain("Approved-by: Ada Lovelace <ada@example.com>");
    expect(history).toContain("Approver-Role: code-owner");
    expect(history).toContain("Foundry-Verdict: pass");

    // Merge into main, in the main checkout.
    await act(() => workflow.merge(created.id));
    const merged = item(created.id);
    expect(merged.status).toBe("merged");
    expect(gitOut(repoDir, "rev-parse", "HEAD")).toBe(merged.mergedSha);
    expect(fs.existsSync(path.join(repoDir, "src", "feature.js"))).toBe(true);
    expect(gitOut(repoDir, "log", "-1", "--format=%an%n%B")).toContain("Approved-by: Ada Lovelace");

    // Live updates were published along the way.
    expect(published.map((p) => p.status)).toContain("needs_input");

    const m = computeMetrics(store, runs);
    expect(m.workItems.byStatus).toEqual({ merged: 1 });
    expect(m.totals.runs).toBe(8);
    expect(m.totals.costUsd).toBeCloseTo(2);
    expect(m.medianCycleTimeMs).not.toBeNull();
    expect(m.verificationPassRate).toBe(1);
    expect(m.stages.find((s) => s.stage === "intent")).toMatchObject({ runs: 2, firstPassRate: 1 });
  });

  it("sends failed verification back to the implementer, using the config from the base commit", async () => {
    setup({
      ...happyScripts,
      implementer: (p, n) => {
        if (n === 1) {
          // Tries to neutralise verification instead of doing the work.
          fs.writeFileSync(path.join(p.cwd, "foundry.json"), JSON.stringify({ verify: "true" }));
          return { document: "# Build notes\n\nNothing yet" };
        }
        writeFeature(p);
        return { document: "# Build notes\n\nAdded the feature" };
      },
    });
    const created = await act(() =>
      workflow.create({ idea: "x", repo: repoDir, title: "Feature" }),
    );
    await act(() => workflow.reply(created.id, "ok"));
    for (let i = 0; i < 4; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));

    const detail = workflow.detail(created.id);
    expect(detail.item).toMatchObject({
      stage: "test",
      status: "awaiting_approval",
      buildAttempts: 1,
    });
    expect(detail.verifications.map((v) => v.passed)).toEqual([false, true]);
    const second = executor.calls.filter((c) => c.agent.name === "implementer")[1]!;
    expect(second.resume).toBe("session-implementer-1");
    expect(second.prompt).toContain("verification command");
    expect(detail.artifacts.filter((a) => a.stage === "build").map((a) => a.version)).toEqual([
      1, 2,
    ]);
  });

  it("requested changes resume the stage session; later-stage changes go back to the implementer", async () => {
    setup(happyScripts);
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await act(() => workflow.reply(created.id, "ok"));

    await expect(workflow.gate(created.id, { decision: "changes" })).rejects.toThrow(/comment/);
    await act(() => workflow.gate(created.id, { decision: "changes", comment: "Add metrics" }));
    const intakeCalls = executor.calls.filter((c) => c.agent.name === "intake");
    expect(intakeCalls.at(-1)).toMatchObject({ resume: "session-intake-1" });
    expect(intakeCalls.at(-1)?.prompt).toContain("Add metrics");
    expect(workflow.detail(created.id).artifacts.map((a) => a.version)).toEqual([1, 2]);

    for (let i = 0; i < 4; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id).stage).toBe("test");
    await act(() => workflow.gate(created.id, { decision: "changes", comment: "Handle errors" }));
    const impl = executor.calls.filter((c) => c.agent.name === "implementer");
    expect(impl).toHaveLength(2);
    expect(impl[1]?.prompt).toContain("Handle errors");
    expect(item(created.id)).toMatchObject({
      stage: "test",
      status: "awaiting_approval",
      buildAttempts: 1,
    });
  });

  it("a failing review sends the work back to Build, then through test and review again", async () => {
    setup({
      ...happyScripts,
      reviewer: (_p, n) =>
        n === 1
          ? { document: "# Review\n\nThe CSV export locks the database.", verdict: "fail" }
          : { document: "# Review\n\nFixed.", verdict: "pass" },
    });
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await act(() => workflow.reply(created.id, "ok"));
    for (let i = 0; i < 5; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));

    // The failed review went straight back to the implementer; the new build passed Test.
    expect(item(created.id)).toMatchObject({
      stage: "test",
      status: "awaiting_approval",
      buildAttempts: 1,
    });
    const impl = executor.calls.filter((c) => c.agent.name === "implementer");
    expect(impl).toHaveLength(2);
    expect(impl[1]!.resume).toBe("session-implementer-1");
    expect(impl[1]!.prompt).toContain("reviewer's review found problems");
    expect(impl[1]!.prompt).toContain("The CSV export locks the database.");

    await act(() => workflow.gate(created.id, { decision: "accept" }));
    const detail = workflow.detail(created.id);
    expect(detail.item).toMatchObject({ stage: "review", status: "awaiting_approval" });
    expect(detail.artifacts.filter((a) => a.stage === "review").map((a) => a.verdict)).toEqual([
      "fail",
      "pass",
    ]);
    // A passing review still needs a comment to request changes.
    await expect(workflow.gate(created.id, { decision: "changes" })).rejects.toThrow(/comment/);
  });

  it("past the rework budget a failed review waits at the gate, and one click sends its findings back", async () => {
    setup({
      ...happyScripts,
      reviewer: () => ({ document: "# Review\n\nMissing input validation.", verdict: "fail" }),
    });
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await act(() => workflow.reply(created.id, "ok"));
    // Plan, design, architecture, build plan, then three rounds of test → failed review.
    for (let i = 0; i < 4; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));
    for (let round = 0; round < 3; round++) {
      await act(() => workflow.gate(created.id, { decision: "accept" }));
    }
    expect(item(created.id)).toMatchObject({
      stage: "review",
      status: "awaiting_approval",
      buildAttempts: 2,
    });

    // No comment needed: the review itself says what to fix.
    await act(() => workflow.gate(created.id, { decision: "changes" }));
    const impl = executor.calls.filter((c) => c.agent.name === "implementer");
    expect(impl).toHaveLength(4);
    expect(impl[3]!.prompt).toContain("Findings in review.md");
    expect(impl[3]!.prompt).toContain("Missing input validation.");
    const detail = workflow.detail(created.id);
    expect(detail.item).toMatchObject({ stage: "test", buildAttempts: 3 });
    expect(detail.gates.at(-1)).toMatchObject({
      stage: "review",
      decision: "changes",
      comment: "Sent back to Build to fix the findings in review.md.",
    });
  });

  it("answers each question separately and sends them to the agent in one reply", async () => {
    setup({
      ...happyScripts,
      intake: (_p, n) =>
        n === 1
          ? { status: "questions", questions: ["Who uses it?", "How many?", "Deadline?"] }
          : { document: "# Intent" },
    });
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await expect(workflow.reply(created.id, { answers: ["Admins"] })).rejects.toThrow(/3 answers/);
    await expect(workflow.reply(created.id, { answers: [" ", "", ""] })).rejects.toThrow(
      /at least one/,
    );
    expect(item(created.id).status).toBe("needs_input");

    await act(() =>
      workflow.reply(created.id, { answers: ["Admins", "", "End of\nMarch"], message: "Thanks" }),
    );
    const prompt = executor.calls.at(-1)?.prompt ?? "";
    expect(executor.calls.at(-1)?.resume).toBe("session-intake-1");
    expect(prompt).toContain("1. Who uses it?\n   Admins");
    expect(prompt).toContain("2. How many?\n   (No answer: use your judgment");
    expect(prompt).toContain("3. Deadline?\n   End of\n   March");
    expect(prompt).toContain("Also:\nThanks");
    expect(item(created.id)).toMatchObject({ status: "awaiting_approval", pendingQuestions: [] });
  });

  it("comments on passages of the document go to the agent and into the gate record", async () => {
    setup(happyScripts);
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await act(() => workflow.reply(created.id, "ok"));

    await act(() =>
      workflow.gate(created.id, {
        decision: "changes",
        annotations: [
          { quote: "No feature.", comment: "Say who is blocked by it" },
          { quote: "Problem", comment: "Rename to Context" },
        ],
      }),
    );
    const prompt = executor.calls.filter((c) => c.agent.name === "intake").at(-1)?.prompt ?? "";
    expect(prompt).toContain("Comments on specific passages:");
    expect(prompt).toContain("1. On:\n   > No feature.\n   Say who is blocked by it");
    expect(prompt).toContain("2. On:\n   > Problem\n   Rename to Context");

    const [gate] = workflow.detail(created.id).gates;
    expect(gate).toMatchObject({ decision: "changes" });
    expect(gate?.comment).toContain("> No feature.");
    const message = gitOut(
      item(created.id).worktreePath,
      "log",
      "--format=%B",
      "-1",
      gate!.commitSha,
    );
    expect(message).toContain("Say who is blocked by it");
  });

  it("reject closes the item; gates refuse when none is open", async () => {
    setup(happyScripts);
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await expect(workflow.gate(created.id, { decision: "accept" })).rejects.toThrow(/no gate/);
    await act(() => workflow.reply(created.id, "ok"));
    await act(() => workflow.gate(created.id, { decision: "reject", comment: "Not now" }));
    expect(item(created.id).status).toBe("rejected");
    expect(await log(item(created.id).worktreePath, 1)).toContain("Rejected-by: Ada Lovelace");
    await expect(workflow.merge(created.id)).rejects.toThrow(/code owner/);
  });

  it("a failed run fails the item; retry starts the stage again", async () => {
    let fail = true;
    setup({
      ...happyScripts,
      intake: () => (fail ? new Error("model overloaded") : { document: "# Intent" }),
    });
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    expect(item(created.id)).toMatchObject({ status: "failed", error: "model overloaded" });
    fail = false;
    await act(() => workflow.retry(created.id));
    expect(item(created.id).status).toBe("awaiting_approval");
    await expect(workflow.retry(created.id)).rejects.toThrow();
  });

  it("an incident on shipped work opens a linked follow-up with the parent's documents", async () => {
    setup({ ...happyScripts, intake: () => ({ document: "# Intent v1" }) });
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await expect(workflow.incident(created.id, { description: "boom" })).rejects.toThrow();
    for (let i = 0; i < 6; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id).status).toBe("done");

    const child = await act(() =>
      workflow.incident(created.id, { description: "Crashes when the flag is off" }),
    );
    expect(child.parentId).toBe(created.id);
    expect(child.title).toBe("Crashes when the flag is off");
    expect(workflow.detail(created.id).children.map((c) => c.id)).toEqual([child.id]);
    const prompt = executor.calls.at(-1)!.prompt;
    expect(prompt).toContain("Crashes when the flag is off");
    expect(prompt).toContain("# Intent v1");
  });

  it("opening a pull request needs the GitHub CLI", async () => {
    setup(
      { ...happyScripts, intake: () => ({ document: "# Intent" }) },
      { hasGh: async () => false },
    );
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await expect(workflow.pullRequest(created.id)).rejects.toThrow(/approved/);
    for (let i = 0; i < 6; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));
    await expect(workflow.pullRequest(created.id)).rejects.toThrow(/gh\) is not installed/);
  });

  it("without a repository, a new one is created in the projects folder", async () => {
    setup(happyScripts);
    const first = await act(() => workflow.create({ idea: "A todo app", title: "Todo app" }));
    expect(first.repoPath).toBe(path.join(projectsDir, "todo-app"));
    expect(first.baseBranch).toBe("main");
    expect(gitOut(first.repoPath, "log", "--format=%an|%s")).toBe("Agent Foundry|Todo app");
    expect(fs.readFileSync(path.join(first.repoPath, "README.md"), "utf8")).toBe("# Todo app\n");
    expect(executor.calls[0]!.prompt).toContain("This is a new project");

    // Same name again: a second repository, never the first one reused.
    const second = await act(() =>
      workflow.create({ idea: "Another", title: "Todo app", repo: " " }),
    );
    expect(second.repoPath).toBe(path.join(projectsDir, "todo-app-2"));
  });

  it("a bare name targets that repository of the projects folder, creating it the first time", async () => {
    setup(happyScripts);
    const a = await act(() => workflow.create({ idea: "x", repo: "shop" }));
    const b = await act(() => workflow.create({ idea: "y", repo: "shop" }));
    expect(a.repoPath).toBe(path.join(projectsDir, "shop"));
    expect(b.repoPath).toBe(a.repoPath);
    expect(gitOut(a.repoPath, "rev-list", "--count", "HEAD")).toBe("1");
    expect(executor.calls[1]!.prompt).not.toContain("new project");
    // An existing repository named by path is used as before, and never prompted as new.
    const c = await act(() => workflow.create({ idea: "z", repo: path.join(repoDir, "src") }));
    expect(c.repoPath).toBe(repoDir);

    fs.mkdirSync(path.join(projectsDir, "notes")); // not a git repository: not offered
    execFileSync("git", ["init", "-q", path.join(projectsDir, "blog")]);
    const list = await workflow.repos();
    expect(list.projectsDir).toBe(projectsDir);
    expect(list.repos.map((r) => [r.name, r.workItems])).toEqual([
      [path.basename(repoDir), 1],
      ["shop", 2],
      ["blog", 0],
    ]);
  });

  it("a path that is not a repository is refused and nothing is created", async () => {
    setup(happyScripts);
    await expect(
      workflow.create({ idea: "x", repo: path.join(projectsDir, "missing", "deep") }),
    ).rejects.toThrow(/does not exist|not a git repository/);
    expect(fs.readdirSync(projectsDir)).toEqual([]);
  });

  it("delete removes the worktree, the branch and the records, and keeps follow-ups", async () => {
    setup({ ...happyScripts, intake: () => ({ document: "# Intent" }) });
    const parent = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    for (let i = 0; i < 6; i++) await act(() => workflow.gate(parent.id, { decision: "accept" }));
    const child = await act(() => workflow.incident(parent.id, { description: "boom" }));
    const { worktreePath, branch } = item(parent.id);

    await workflow.delete(parent.id);
    expect(() => workflow.detail(parent.id)).toThrow(/not found/);
    expect(runs.listRunsForWorkItem(parent.id)).toEqual([]);
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect(gitOut(repoDir, "branch", "--list", branch)).toBe("");
    expect(item(child.id).parentId).toBeNull();
    expect(deleted).toEqual([parent.id]);
    expect(fs.existsSync(repoDir)).toBe(true);
    await expect(workflow.delete(parent.id)).rejects.toThrow(/not found/);
  });

  it("delete stops the agent still working on the item", async () => {
    setup({
      ...happyScripts,
      intake: (p) =>
        new Promise<Reply>((resolve) =>
          p.signal.addEventListener("abort", () => resolve(new Error("aborted"))),
        ),
    });
    const created = await workflow.create({ idea: "x", repo: repoDir });
    const [run] = runs.listRunsForWorkItem(created.id);
    expect(manager.isActive(run!.id)).toBe(true);
    await workflow.delete(created.id);
    await workflow.idle();
    expect(manager.isActive(run!.id)).toBe(false);
    expect(workflow.list()).toEqual([]);
  });

  it("restart from a stage discards it and every later stage, then runs it again", async () => {
    setup({ ...happyScripts, intake: () => ({ document: "# Intent" }) });
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    for (let i = 0; i < 6; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));
    const done = item(created.id);
    expect(done.status).toBe("done");
    const feature = path.join(done.worktreePath, "src", "feature.js");
    expect(fs.existsSync(feature)).toBe(true);
    const architectCalls = () => executor.calls.filter((c) => c.agent.name === "architect").length;
    expect(architectCalls()).toBe(1);

    await act(() =>
      workflow.restart(created.id, { stage: "architecture", comment: "Use SQLite instead" }),
    );
    const restarted = workflow.detail(created.id);
    expect(restarted.item).toMatchObject({
      stage: "architecture",
      status: "awaiting_approval",
      buildAttempts: 0,
    });
    expect(architectCalls()).toBe(2);
    expect(restarted.artifacts.map((a) => `${a.stage}@${a.version}`)).toEqual([
      "intent@1",
      "spec@1",
      "architecture@1",
    ]);
    expect(restarted.gates.map((g) => g.stage)).toEqual(["intent", "spec"]);
    expect(restarted.verifications).toEqual([]);
    // The code and later documents are gone from the branch; the decision is recorded.
    expect(fs.existsSync(feature)).toBe(false);
    expect(fs.existsSync(path.join(done.worktreePath, `intent/${done.slug}/plan.md`))).toBe(false);
    const record = gitOut(done.worktreePath, "log", "-1", "--skip=1", "--format=%an%n%B");
    expect(record).toContain("Ada Lovelace");
    expect(record).toContain("restarted from Architecture");
    expect(record).toContain("Use SQLite instead");
    expect(record).toContain("Restarted-by: Ada Lovelace <ada@example.com>");
    expect(record).toContain("Foundry-Restart-From: architecture");

    // The pipeline goes on from there as usual.
    for (let i = 0; i < 2; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));
    const again = workflow.detail(created.id);
    expect(again.item).toMatchObject({ stage: "test", status: "awaiting_approval" });
    expect(again.verifications).toHaveLength(1);
    expect(fs.existsSync(feature)).toBe(true);
  });

  it("restart from test keeps the build and verifies it again", async () => {
    setup(happyScripts);
    const created = await act(() => workflow.create({ idea: "x", repo: repoDir }));
    await act(() => workflow.reply(created.id, "ok"));
    for (let i = 0; i < 4; i++) await act(() => workflow.gate(created.id, { decision: "accept" }));
    expect(item(created.id).stage).toBe("test");
    const implementer = () => executor.calls.filter((c) => c.agent.name === "implementer").length;
    expect(implementer()).toBe(1);

    await act(() => workflow.restart(created.id, { stage: "test" }));
    const detail = workflow.detail(created.id);
    expect(detail.item).toMatchObject({ stage: "test", status: "awaiting_approval" });
    expect(implementer()).toBe(1);
    expect(detail.verifications).toHaveLength(1);
    expect(detail.artifacts.filter((a) => a.stage === "test").map((a) => a.version)).toEqual([1]);
    expect(fs.existsSync(path.join(detail.item.worktreePath, "src", "feature.js"))).toBe(true);
  });

  it("restart stops the agent at work, and refuses later stages, merged items and open PRs", async () => {
    setup({
      ...happyScripts,
      intake: (p, n) =>
        n === 1
          ? new Promise<Reply>((resolve) =>
              p.signal.addEventListener("abort", () => resolve(new Error("aborted"))),
            )
          : { document: "# Intent" },
    });
    const created = await workflow.create({ idea: "x", repo: repoDir });
    await expect(workflow.restart(created.id, { stage: "spec" })).rejects.toThrow(/earlier/);
    await act(() => workflow.restart(created.id, { stage: "intent" }));
    // The stopped run did not fail the item: the new intake run drafted the intent.
    expect(item(created.id)).toMatchObject({ stage: "intent", status: "awaiting_approval" });

    store.update(created.id, { prUrl: "https://example.com/pr/1" }, new Date().toISOString());
    await expect(workflow.restart(created.id, { stage: "intent" })).rejects.toThrow(/pull request/);
    store.update(created.id, { prUrl: null, status: "merged" }, new Date().toISOString());
    await expect(workflow.restart(created.id, { stage: "intent" })).rejects.toThrow(/incident/);
  });

  it("recoverInterrupted fails items left mid-stage", async () => {
    setup({ ...happyScripts, intake: () => new Promise<Reply>(() => undefined) });
    const created = await workflow.create({ idea: "x", repo: repoDir });
    expect(workflow.recoverInterrupted()).toBe(1);
    expect(item(created.id)).toMatchObject({ status: "failed" });
  });
});
