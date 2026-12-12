import { query, type HookCallback, type Options } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@foundry/shared";
import { effectiveTools, type AgentExecutor, type ExecuteParams } from "./executor.js";
import { evaluateToolCall } from "./guard.js";
import { normalizeMessage } from "./normalize.js";

/** Tool the CLI exposes when `outputFormat` is set; calling it delivers the final JSON. */
export const STRUCTURED_OUTPUT_TOOL = "StructuredOutput";

/** CLI stderr lines kept to explain a failure. */
const STDERR_TAIL_LINES = 20;

/** Runs an agent through the Claude Agent SDK (which starts the `claude` CLI). */
export class SdkExecutor implements AgentExecutor {
  async execute(
    { agent, prompt, cwd, signal, resume, outputSchema }: ExecuteParams,
    onEvent: (event: AgentEvent) => void,
  ): Promise<void> {
    const abortController = new AbortController();
    const forwardAbort = () => abortController.abort();
    signal.addEventListener("abort", forwardAbort, { once: true });

    const stderrTail: string[] = [];
    const tools = effectiveTools(agent);
    // With an output schema the CLI adds a StructuredOutput tool: the agent's final answer.
    const permitted = outputSchema ? [...tools, STRUCTURED_OUTPUT_TOOL] : tools;

    // The guard runs on EVERY tool call, reads included.
    const guardHook: HookCallback = async (input) => {
      if (input.hook_event_name !== "PreToolUse") return {};
      const decision = evaluateToolCall(input.tool_name, input.tool_input, {
        cwd,
        allowedTools: permitted,
      });
      if (decision.allow) return {};
      onEvent({ kind: "permission_denied", tool: input.tool_name, reason: decision.reason });
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: decision.reason,
        },
      };
    };

    const options: Options = {
      cwd,
      abortController,
      resume,
      model: agent.model,
      maxTurns: agent.maxTurns,
      maxBudgetUsd: agent.maxBudgetUsd,
      // Only the agent's tools exist and they are pre-approved; anything else is denied
      // without asking (nobody would answer an interactive prompt).
      tools,
      allowedTools: permitted,
      permissionMode: "dontAsk",
      skills: agent.skills,
      // CLAUDE.md, skills and settings of the target repo, but NOT the user's global
      // settings (personal plugins and hooks would block the agent).
      settingSources: ["project", "local"],
      // No inherited MCP servers (.mcp.json, plugins, the account's claude.ai connectors):
      // the agent only sees its own tools. Per-agent MCP will be an explicit option.
      strictMcpConfig: true,
      mcpServers: {},
      // FOUNDRY_AGENT lets project hooks (e.g. .claude/hooks/architecture-doc.mjs) skip agent runs.
      env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false", FOUNDRY_AGENT: "1" },
      systemPrompt: { type: "preset", preset: "claude_code", append: agent.systemPrompt },
      outputFormat: outputSchema ? { type: "json_schema", schema: outputSchema } : undefined,
      hooks: { PreToolUse: [{ hooks: [guardHook] }] },
      stderr: (data) => {
        stderrTail.push(...data.split("\n").filter(Boolean));
        stderrTail.splice(0, Math.max(0, stderrTail.length - STDERR_TAIL_LINES));
      },
    };

    try {
      for await (const message of query({ prompt, options })) {
        for (const event of normalizeMessage(message)) onEvent(event);
      }
    } catch (err) {
      if (signal.aborted) return;
      const detail = stderrTail.length ? `\n${stderrTail.join("\n")}` : "";
      throw new Error(`${err instanceof Error ? err.message : String(err)}${detail}`, {
        cause: err,
      });
    } finally {
      signal.removeEventListener("abort", forwardAbort);
    }
  }
}
