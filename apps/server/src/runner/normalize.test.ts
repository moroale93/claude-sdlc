import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { MAX_TOOL_RESULT_CHARS, normalizeMessage, toolResultToText } from "./normalize.js";

/** I messaggi reali hanno molti campi in più: nei test bastano quelli letti. */
const msg = (m: unknown) => m as SDKMessage;

describe("normalizeMessage", () => {
  it("system/init → init", () => {
    const events = normalizeMessage(
      msg({
        type: "system",
        subtype: "init",
        session_id: "s1",
        model: "claude-opus-5-5",
        tools: ["Read"],
        cwd: "/repo",
      }),
    );
    expect(events).toEqual([
      { kind: "init", sessionId: "s1", model: "claude-opus-5-5", tools: ["Read"], cwd: "/repo" },
    ]);
  });

  it("ignora altri messaggi di sistema", () => {
    expect(normalizeMessage(msg({ type: "system", subtype: "status" }))).toEqual([]);
  });

  it("assistant → text e tool_use, saltando thinking e testo vuoto", () => {
    const events = normalizeMessage(
      msg({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          content: [
            { type: "thinking", thinking: "" },
            { type: "text", text: "  " },
            { type: "text", text: "Leggo il file." },
            { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } },
          ],
        },
      }),
    );
    expect(events).toEqual([
      { kind: "text", text: "Leggo il file.", parentToolUseId: null },
      {
        kind: "tool_use",
        toolUseId: "t1",
        name: "Read",
        input: { file_path: "a.ts" },
        parentToolUseId: null,
      },
    ]);
  });

  it("user/tool_result → tool_result troncato", () => {
    const long = "x".repeat(MAX_TOOL_RESULT_CHARS + 10);
    const [event] = normalizeMessage(
      msg({
        type: "user",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: long, is_error: true }],
        },
      }),
    );
    expect(event).toMatchObject({ kind: "tool_result", toolUseId: "t1", isError: true });
    expect(event && "content" in event && event.content).toContain("troncato, 10 caratteri");
  });

  it("result success → result con costo e token (cache inclusa nell'input)", () => {
    const [event] = normalizeMessage(
      msg({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Fatto",
        total_cost_usd: 0.12,
        num_turns: 4,
        duration_ms: 9000,
        usage: {
          input_tokens: 100,
          cache_creation_input_tokens: 50,
          cache_read_input_tokens: 1000,
          output_tokens: 300,
        },
      }),
    );
    expect(event).toEqual({
      kind: "result",
      subtype: "success",
      isError: false,
      text: "Fatto",
      costUsd: 0.12,
      numTurns: 4,
      durationMs: 9000,
      inputTokens: 1150,
      outputTokens: 300,
      errors: [],
    });
  });

  it("result di errore → errori riportati e text null", () => {
    const [event] = normalizeMessage(
      msg({
        type: "result",
        subtype: "error_max_budget_usd",
        is_error: true,
        errors: ["budget superato"],
        total_cost_usd: 2,
        num_turns: 10,
        duration_ms: 1,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
    expect(event).toMatchObject({
      subtype: "error_max_budget_usd",
      isError: true,
      text: null,
      errors: ["budget superato"],
    });
  });
});

describe("toolResultToText", () => {
  it("unisce i blocchi di testo e segnala le immagini", () => {
    expect(
      toolResultToText([
        { type: "text", text: "a" },
        { type: "image", source: {} },
        { type: "text", text: "b" },
      ]),
    ).toBe("a\n[immagine]\nb");
  });
});
