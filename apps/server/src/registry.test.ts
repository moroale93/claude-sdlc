import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAgents, parseAgentFile } from "./registry.js";

const agentMd = (frontmatter: string, body = "Prompt di sistema.") =>
  `---\n${frontmatter}\n---\n\n${body}\n`;

describe("parseAgentFile", () => {
  it("legge il formato nativo Claude Code con tools come stringa", () => {
    const agent = parseAgentFile(
      "/a/planner.md",
      agentMd("name: planner\ndescription: Pianifica\ntools: Read, Glob,  Grep\nmodel: opus"),
    );
    expect(agent).toEqual({
      name: "planner",
      description: "Pianifica",
      tools: ["Read", "Glob", "Grep"],
      model: "opus",
      maxTurns: 40,
      maxBudgetUsd: 2,
      systemPrompt: "Prompt di sistema.",
      file: "/a/planner.md",
    });
  });

  it("accetta tools come lista e tratta model: inherit come default", () => {
    const agent = parseAgentFile(
      "/a/x.md",
      agentMd("name: x\ndescription: d\ntools: [Read, Bash]\nmodel: inherit\nmaxTurns: 7"),
    );
    expect(agent.tools).toEqual(["Read", "Bash"]);
    expect(agent.model).toBeUndefined();
    expect(agent.maxTurns).toBe(7);
  });

  it("parses skills as all, a list, or a comma-separated string", () => {
    const md = (skills: string) =>
      parseAgentFile("/a", agentMd(`name: x\ndescription: d\ntools: Read\nskills: ${skills}`));
    expect(md("all").skills).toBe("all");
    expect(md("[api, testing]").skills).toEqual(["api", "testing"]);
    expect(md("api, testing").skills).toEqual(["api", "testing"]);
  });

  it("rifiuta nomi non validi e tools vuoti", () => {
    expect(() =>
      parseAgentFile("/a", agentMd("name: Non Valido\ndescription: d\ntools: Read")),
    ).toThrow();
    expect(() => parseAgentFile("/a", agentMd("name: ok\ndescription: d\ntools: ' , '"))).toThrow(
      /at least one tool/,
    );
  });
});

describe("loadAgents", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("carica i file validi e riporta quelli scartati senza fallire", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "foundry-agents-"));
    fs.writeFileSync(path.join(dir, "a.md"), agentMd("name: a\ndescription: d\ntools: Read"));
    fs.writeFileSync(path.join(dir, "b.md"), agentMd("name: a\ndescription: dup\ntools: Read"));
    fs.writeFileSync(path.join(dir, "c.md"), agentMd("description: senza nome\ntools: Read"));
    fs.writeFileSync(path.join(dir, "note.txt"), "ignorato");

    const { agents, errors } = loadAgents(dir);
    expect([...agents.keys()]).toEqual(["a"]);
    expect(errors.map((e) => path.basename(e.file))).toEqual(["b.md", "c.md"]);
    expect(errors[0]?.error).toContain("duplicate");
  });

  it("restituisce un registro vuoto se la cartella non esiste", () => {
    expect(loadAgents("/non/esiste").agents.size).toBe(0);
  });

  it("carica i 3 agenti del progetto", () => {
    const projectDir = path.resolve(import.meta.dirname, "../../../.claude/agents");
    const { agents, errors } = loadAgents(projectDir);
    expect(errors).toEqual([]);
    expect([...agents.keys()].sort()).toEqual([
      "architect",
      "designer",
      "implementer",
      "intake",
      "planner",
      "reviewer",
      "verifier",
    ]);
    // Only the implementer writes; every other stage agent is read-only.
    for (const name of ["intake", "designer", "architect", "planner", "verifier", "reviewer"]) {
      expect(agents.get(name)?.tools, name).not.toContain("Edit");
      expect(agents.get(name)?.tools, name).not.toContain("Write");
    }
    expect(agents.get("implementer")?.tools).toContain("Edit");
    expect(agents.get("designer")?.skills).toBe("all");
    expect(agents.get("architect")?.skills).toBe("all");
    expect(agents.get("planner")?.skills).toBeUndefined();
  });
});
