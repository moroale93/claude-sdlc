import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@foundry/shared";

/** Limite di caratteri per l'output di uno strumento salvato in un evento. */
export const MAX_TOOL_RESULT_CHARS = 4000;

function truncate(text: string, max = MAX_TOOL_RESULT_CHARS): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n… [troncato, ${text.length - max} caratteri in più]`;
}

/** Converte il contenuto di un tool_result (stringa o blocchi) in testo. */
export function toolResultToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: unknown) => {
      const b = block as { type?: string; text?: unknown };
      if (b.type === "text" && typeof b.text === "string") return b.text;
      if (b.type === "image") return "[immagine]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * Traduce un messaggio dell'SDK in zero o più eventi Foundry.
 * I tipi di messaggio non rilevanti per la UI vengono ignorati.
 */
export function normalizeMessage(msg: SDKMessage): AgentEvent[] {
  switch (msg.type) {
    case "system": {
      if (msg.subtype !== "init") return [];
      const init = msg as Extract<SDKMessage, { type: "system"; subtype: "init" }>;
      return [
        {
          kind: "init",
          sessionId: init.session_id,
          model: init.model,
          tools: init.tools,
          cwd: init.cwd,
        },
      ];
    }

    case "assistant": {
      const events: AgentEvent[] = [];
      const parentToolUseId = msg.parent_tool_use_id;
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text.trim()) {
          events.push({ kind: "text", text: block.text, parentToolUseId });
        } else if (block.type === "tool_use") {
          events.push({
            kind: "tool_use",
            toolUseId: block.id,
            name: block.name,
            input: block.input,
            parentToolUseId,
          });
        }
      }
      return events;
    }

    case "user": {
      const content = msg.message.content;
      if (typeof content === "string") return [];
      const events: AgentEvent[] = [];
      for (const block of content) {
        if (block.type === "tool_result") {
          events.push({
            kind: "tool_result",
            toolUseId: block.tool_use_id,
            isError: block.is_error === true,
            content: truncate(toolResultToText(block.content)),
            parentToolUseId: msg.parent_tool_use_id,
          });
        }
      }
      return events;
    }

    case "result": {
      const usage = msg.usage;
      const inputTokens =
        (usage.input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0);
      return [
        {
          kind: "result",
          subtype: msg.subtype,
          isError: msg.is_error,
          text: msg.subtype === "success" ? msg.result : null,
          structuredOutput: msg.subtype === "success" ? msg.structured_output : undefined,
          costUsd: msg.total_cost_usd,
          numTurns: msg.num_turns,
          durationMs: msg.duration_ms,
          inputTokens,
          outputTokens: usage.output_tokens ?? 0,
          errors: msg.subtype === "success" ? [] : msg.errors,
        },
      ];
    }

    default:
      return [];
  }
}
