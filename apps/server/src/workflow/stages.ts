import { randomBytes } from "node:crypto";
import { StageOutput, type ApproverRole, type Stage, type WorkItem } from "@foundry/shared";
import type { ResultEvent } from "../runner/runManager.js";

export type AgentStage = Exclude<Stage, "done">;

/**
 * One stage of the playbook: which agent works on it, the document it commits under
 * `intent/<slug>/`, and the human role that owns its gate (null = no human gate).
 */
export interface StageDef {
  stage: AgentStage;
  label: string;
  agent: string;
  file: string;
  role: ApproverRole | null;
  next: Stage;
}

export const STAGE_DEFS: Record<AgentStage, StageDef> = {
  intent: {
    stage: "intent",
    label: "Plan",
    agent: "intake",
    file: "intent.md",
    role: "product-owner",
    next: "spec",
  },
  spec: {
    stage: "spec",
    label: "Design",
    agent: "designer",
    file: "spec.md",
    role: "product-owner",
    next: "plan",
  },
  plan: {
    stage: "plan",
    label: "Build plan",
    agent: "planner",
    file: "plan.md",
    role: "engineer",
    next: "build",
  },
  // Build has no gate of its own: its output goes straight to verification.
  build: {
    stage: "build",
    label: "Build",
    agent: "implementer",
    file: "build.md",
    role: null,
    next: "test",
  },
  test: {
    stage: "test",
    label: "Test",
    agent: "verifier",
    file: "test-report.md",
    role: "tech-lead",
    next: "review",
  },
  review: {
    stage: "review",
    label: "Review",
    agent: "reviewer",
    file: "review.md",
    role: "code-owner",
    next: "done",
  },
};

/** Stages whose document is written by the agent and committed by Foundry. */
export const DOCUMENT_STAGES: readonly AgentStage[] = ["intent", "spec", "plan"];

/** Verification failures / failed verdicts sent back to the implementer before a human decides. */
export const MAX_AUTO_REWORK = 2;

export function stageDef(stage: Stage): StageDef | undefined {
  return stage === "done" ? undefined : STAGE_DEFS[stage];
}

export const docDir = (slug: string) => `intent/${slug}`;
export const artifactPath = (slug: string, def: StageDef) => `${docDir(slug)}/${def.file}`;

/**
 * JSON schema every stage agent answers with (SDK structured output).
 * All properties are required so the schema is valid for strict structured outputs.
 */
export const STAGE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: {
      type: "string",
      enum: ["questions", "draft"],
      description: "questions: you need answers before you can finish. draft: your work is done.",
    },
    questions: {
      type: "array",
      items: { type: "string" },
      description: "Questions for the human (empty when status is draft).",
    },
    document: {
      type: "string",
      description: "The complete markdown document when status is draft, otherwise empty.",
    },
    title: { type: "string", description: "Short title for the work item (max 80 chars)." },
    concerns: {
      type: "array",
      items: { type: "string" },
      description: "Issues a human must resolve, e.g. conflicting policies (may be empty).",
    },
    verdict: {
      type: "string",
      enum: ["pass", "fail", "none"],
      description: "Test and review stages: pass or fail. Other stages: none.",
    },
  },
  required: ["status", "questions", "document", "title", "concerns", "verdict"],
};

/**
 * Reads the stage output from a run result: the JSON the agent delivered through the
 * structured-output tool. Plain text is never committed as a document — an agent that could
 * not answer properly fails the stage, and its text is shown to the human instead.
 */
export function parseStageOutput(
  result: ResultEvent | undefined,
): { ok: true; output: StageOutput } | { ok: false; reason: string } {
  if (!result) return { ok: false, reason: "The agent ended without a result" };
  const parsed = StageOutput.safeParse(result.structuredOutput);
  if (result.structuredOutput != null && parsed.success) return { ok: true, output: parsed.data };
  const text = result.text?.trim();
  return {
    ok: false,
    reason: `The agent did not return its structured answer.${
      text ? `\n\nIts last message:\n${text.slice(0, 2000)}` : ""
    }`,
  };
}

export function slugify(text: string): string {
  const base = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `${base || "item"}-${randomBytes(2).toString("hex")}`;
}

export function deriveTitle(idea: string): string {
  const line = idea.trim().split("\n")[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 77)}…` : line || "Untitled";
}

const quote = (text: string) => ['"""', text, '"""'].join("\n");

export interface PromptContext {
  item: WorkItem;
  /** The originator chose the title: the intake agent must keep it. */
  titleGiven: boolean;
  /** Foundry created the repository for this item: it holds nothing but a README yet. */
  newRepo?: boolean;
  /** Test stage: what the verification command reported. */
  verification?: { command: string; exitCode: number | null; passed: boolean; output: string };
  /** Maintain: documents of the work item this one follows up. */
  parentDocs?: { title: string; branch: string; intent?: string; spec?: string };
}

/** Prompt that starts a stage from scratch (fresh session). */
export function stagePrompt(stage: AgentStage, ctx: PromptContext): string {
  const { item } = ctx;
  const dir = docDir(item.slug);
  const codeDiff = `git diff ${item.baseSha} HEAD -- . ':(exclude)intent'`;
  switch (stage) {
    case "intent":
      return [
        `New work item "${item.slug}".`,
        "",
        "The originator's request, in their own words:",
        quote(item.idea),
        ctx.titleGiven ? `\nThe originator chose this title, keep it: "${item.title}".` : "",
        ctx.newRepo
          ? "\nThis is a new project: Foundry just created its repository, which holds only a " +
            "README. There is no existing code, stack or convention to follow yet."
          : "",
        ctx.parentDocs
          ? [
              "",
              `This is a follow-up of the earlier work item "${ctx.parentDocs.title}"`,
              `(branch ${ctx.parentDocs.branch}). Its accepted intent and spec, for context:`,
              quote(ctx.parentDocs.intent ?? "(no intent.md)"),
              quote(ctx.parentDocs.spec ?? "(no spec.md)"),
            ].join("\n")
          : "",
        "",
        `When the intent is complete it will be committed as ${dir}/intent.md.`,
      ].join("\n");
    case "spec":
      return [
        `Work item "${item.slug}": the product owner accepted ${dir}/intent.md. Read it first.`,
        "",
        `Write the requirements-and-design spec. It will be committed as ${dir}/spec.md.`,
      ].join("\n");
    case "plan":
      return [
        `Work item "${item.slug}": ${dir}/intent.md and ${dir}/spec.md are accepted. Read both,`,
        "then explore the code and write the implementation plan.",
        `It will be committed as ${dir}/plan.md. Do not modify any file.`,
      ].join("\n");
    case "build":
      return [
        `Work item "${item.slug}": the engineer accepted ${dir}/plan.md.`,
        `Read ${dir}/intent.md, ${dir}/spec.md and ${dir}/plan.md, then implement the plan in this`,
        "folder, with tests. Run the tests before you finish.",
        "",
        "Do not commit, switch branches or edit the files in intent/: Foundry commits your changes",
        `together with your build notes (${dir}/build.md).`,
      ].join("\n");
    case "test": {
      const v = ctx.verification;
      return [
        `Work item "${item.slug}": the implementation is committed. Verify it.`,
        "",
        `Read ${dir}/spec.md and ${dir}/plan.md, then inspect the code changes with:`,
        `  ${codeDiff}`,
        "",
        v
          ? [
              `Foundry ran the repository's verification command \`${v.command}\`:`,
              `exit code ${v.exitCode ?? "none"} (${v.passed ? "passed" : "FAILED"}). Output tail:`,
              quote(v.output || "(no output)"),
            ].join("\n")
          : "The repository defines no verification command: run the relevant tests yourself.",
        "",
        `Write the test report (committed as ${dir}/test-report.md) and give a verdict: "pass" only`,
        "if the change does what the spec asks, the tests cover it and they pass. Do not modify files.",
      ].join("\n");
    }
    case "review":
      return [
        `Work item "${item.slug}": the tech lead accepted the test report. Review the change`,
        "the way a careful code owner reviews a pull request.",
        "",
        `Context: ${dir}/intent.md, ${dir}/spec.md, ${dir}/plan.md, ${dir}/test-report.md.`,
        `Code changes: ${codeDiff}`,
        "If the repository has a REVIEW.md, apply its rules first.",
        "",
        `Write the review (committed as ${dir}/review.md) and a verdict: "pass" when you would`,
        "approve the pull request as is. Do not modify files.",
      ].join("\n");
  }
}

/** Prompt that resumes the stage's session with the reviewer's requested changes. */
export function changesPrompt(def: StageDef, version: number, comment: string): string {
  return [
    `The ${def.role ?? "reviewer"} reviewed draft v${version} of ${def.file} and requested changes:`,
    quote(comment),
    'Revise the document and return the complete updated version (status "draft"),',
    'or ask questions (status "questions") if you need clarification first.',
  ].join("\n");
}

/** Prompt that sends the implementer back to work (resumes its session when possible). */
export function reworkPrompt(item: WorkItem, source: string, feedback: string): string {
  return [
    `Your implementation of "${item.slug}" needs more work. ${source}:`,
    quote(feedback),
    "Fix the problems in this folder, run the tests again, and return updated build notes",
    `(the complete ${docDir(item.slug)}/build.md, status "draft"). Do not commit.`,
  ].join("\n");
}

/** Body of the pull request, also committed as `intent/<slug>/pr.md`. */
export function pullRequestBody(args: {
  item: WorkItem;
  stat: string;
  verification: { command: string; passed: boolean } | null;
  testVerdict: string;
  reviewVerdict: string;
}): string {
  const { item } = args;
  const dir = docDir(item.slug);
  return [
    `# ${item.title}`,
    "",
    "## Why",
    "",
    `Intent: [${dir}/intent.md](${dir}/intent.md) · Spec: [${dir}/spec.md](${dir}/spec.md) · ` +
      `Plan: [${dir}/plan.md](${dir}/plan.md)`,
    "",
    "## Changes",
    "",
    "```",
    args.stat || "(no code changes)",
    "```",
    "",
    "## Verification",
    "",
    args.verification
      ? `- \`${args.verification.command}\`: ${args.verification.passed ? "passed" : "failed"}`
      : "- No verification command configured",
    `- Verifier verdict: ${args.testVerdict} ([test-report.md](${dir}/test-report.md))`,
    `- Review agent verdict: ${args.reviewVerdict} ([review.md](${dir}/review.md))`,
    "",
    "Every stage was approved by a human; the approvals are commits on this branch",
    "(`git log --format='%an %s%n%(trailers)'`).",
  ].join("\n");
}
