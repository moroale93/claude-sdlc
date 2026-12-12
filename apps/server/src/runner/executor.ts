import type { AgentEvent, AgentInfo } from "@foundry/shared";

/** Agent loaded from file: metadata + system prompt (markdown body). */
export interface LoadedAgent extends AgentInfo {
  systemPrompt: string;
  /** Path of the `.md` file it was loaded from. */
  file: string;
}

export interface ExecuteParams {
  agent: LoadedAgent;
  prompt: string;
  /** Absolute folder of the run. */
  cwd: string;
  signal: AbortSignal;
  /** Session to continue (follow-up turn, requested changes). */
  resume?: string;
  /** JSON schema the final answer must match; returned as `structuredOutput`. */
  outputSchema?: Record<string, unknown>;
}

/**
 * Runs an agent and emits normalised events. Resolves when the agent is done (the last
 * event is normally `result`) and throws if the process fails.
 * Abstraction over the SDK: tests use a fake executor.
 */
export interface AgentExecutor {
  execute(params: ExecuteParams, onEvent: (event: AgentEvent) => void): Promise<void>;
}

/** Tools the agent actually gets: its own list, plus `Skill` when skills are enabled. */
export function effectiveTools(agent: LoadedAgent): string[] {
  return agent.skills ? [...new Set([...agent.tools, "Skill"])] : agent.tools;
}
