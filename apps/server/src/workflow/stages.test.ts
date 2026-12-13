import { describe, expect, it } from "vitest";
import type { ResultEvent } from "../runner/runManager.js";
import { deriveTitle, parseStageOutput, slugify, stagePrompt } from "./stages.js";

const result = (patch: Partial<ResultEvent>): ResultEvent => ({
  kind: "result",
  subtype: "success",
  isError: false,
  text: null,
  costUsd: 0,
  numTurns: 1,
  durationMs: 1,
  inputTokens: 0,
  outputTokens: 0,
  errors: [],
  ...patch,
});

describe("parseStageOutput", () => {
  it("accepts the structured answer and fills defaults", () => {
    const parsed = parseStageOutput(
      result({ structuredOutput: { status: "draft", document: "# D" } }),
    );
    expect(parsed).toEqual({
      ok: true,
      output: { status: "draft", document: "# D", questions: [], concerns: [], verdict: "none" },
    });
  });

  it("never turns plain text into a document: it fails with the agent's message", () => {
    const parsed = parseStageOutput(result({ text: "Sorry, I could not call the tool." }));
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.reason).toContain("Sorry, I could not call the tool.");
  });

  it("rejects malformed structured output and a missing result", () => {
    expect(parseStageOutput(result({ structuredOutput: { status: "maybe" } })).ok).toBe(false);
    expect(parseStageOutput(undefined).ok).toBe(false);
  });
});

describe("slugs, titles and prompts", () => {
  it("slugifies with a random suffix, folding accents", () => {
    expect(slugify("Perché il login è lento?")).toMatch(/^perche-il-login-e-lento-[0-9a-f]{4}$/);
    expect(slugify("!!!")).toMatch(/^item-[0-9a-f]{4}$/);
  });

  it("derives the title from the first line", () => {
    expect(deriveTitle("Fix checkout\nmore detail")).toBe("Fix checkout");
    expect(deriveTitle("x".repeat(100))).toHaveLength(78);
  });

  it("points the reviewer at the code diff against the base commit", () => {
    const prompt = stagePrompt("review", {
      titleGiven: true,
      item: { slug: "s", baseSha: "abc123" } as never,
    });
    expect(prompt).toContain("git diff abc123 HEAD -- . ':(exclude)intent'");
    expect(prompt).toContain("REVIEW.md");
  });

  it("asks the architect for mermaid diagrams", () => {
    const prompt = stagePrompt("architecture", {
      titleGiven: true,
      item: { slug: "s", baseSha: "abc123" } as never,
    });
    expect(prompt).toContain("```mermaid");
  });
});
