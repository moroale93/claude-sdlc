import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { z } from "zod";
import type { LoadedAgent } from "./runner/executor.js";

const DEFAULT_MAX_TURNS = 40;
const DEFAULT_MAX_BUDGET_USD = 2;

/** Frontmatter: native Claude Code format (`tools` as a "A, B" string) + Foundry fields. */
const Frontmatter = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "use lowercase letters, digits and dashes"),
  description: z.string().min(1),
  tools: z.union([z.string(), z.array(z.string())]),
  model: z.string().optional(),
  maxTurns: z.number().int().positive().default(DEFAULT_MAX_TURNS),
  maxBudgetUsd: z.number().positive().default(DEFAULT_MAX_BUDGET_USD),
  /** `all`, or a list / comma-separated string of skill names. Omitted = no skills. */
  skills: z.union([z.string(), z.array(z.string())]).optional(),
});

function parseSkills(raw: string | string[] | undefined): "all" | string[] | undefined {
  if (raw === undefined) return undefined;
  if (raw === "all") return "all";
  const list = (Array.isArray(raw) ? raw : raw.split(",")).map((s) => s.trim()).filter(Boolean);
  return list.length ? list : undefined;
}

export interface RegistryResult {
  agents: Map<string, LoadedAgent>;
  /** Skipped files and why: logged instead of failing the whole load. */
  errors: { file: string; error: string }[];
}

export function parseAgentFile(file: string, source: string): LoadedAgent {
  const { data, content } = matter(source);
  const fm = Frontmatter.parse(data);
  const tools = (Array.isArray(fm.tools) ? fm.tools : fm.tools.split(","))
    .map((t) => t.trim())
    .filter(Boolean);
  if (tools.length === 0) throw new Error("`tools` needs at least one tool");
  return {
    name: fm.name,
    description: fm.description,
    tools,
    model: fm.model && fm.model !== "inherit" ? fm.model : undefined,
    maxTurns: fm.maxTurns,
    maxBudgetUsd: fm.maxBudgetUsd,
    skills: parseSkills(fm.skills),
    systemPrompt: content.trim(),
    file,
  };
}

/** Reads every `*.md` agent in the folder. Re-read on each call: no restart needed. */
export function loadAgents(dir: string): RegistryResult {
  const agents = new Map<string, LoadedAgent>();
  const errors: RegistryResult["errors"] = [];
  if (!fs.existsSync(dir)) return { agents, errors };

  for (const entry of fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()) {
    const file = path.join(dir, entry);
    try {
      const agent = parseAgentFile(file, fs.readFileSync(file, "utf8"));
      if (agents.has(agent.name)) throw new Error(`duplicate name: ${agent.name}`);
      agents.set(agent.name, agent);
    } catch (err) {
      const error =
        err instanceof z.ZodError
          ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
          : err instanceof Error
            ? err.message
            : String(err);
      errors.push({ file, error });
    }
  }
  return { agents, errors };
}
