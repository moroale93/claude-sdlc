import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addWorktree,
  branchExists,
  commitEmpty,
  commitFile,
  GitError,
  log,
  repoRoot,
  userIdentity,
} from "./git.js";
import { makeRepo } from "./testRepo.js";

describe("git", () => {
  let repo: string;
  const cleanup: string[] = [];

  beforeEach(() => {
    repo = makeRepo();
    cleanup.push(repo);
  });
  afterEach(() => {
    for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("finds the repo root from a subfolder and rejects non-repos", async () => {
    expect(await repoRoot(path.join(repo, "src"))).toBe(repo);
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "foundry-plain-"));
    cleanup.push(plain);
    await expect(repoRoot(plain)).rejects.toThrow(GitError);
    await expect(repoRoot("/does/not/exist")).rejects.toThrow(/does not exist/);
  });

  it("reads the user's identity", async () => {
    expect(await userIdentity(repo)).toEqual({ name: "Ada Lovelace", email: "ada@example.com" });
  });

  it("creates a worktree on a new branch, commits a file and an approval", async () => {
    const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "foundry-wt-")), "item");
    cleanup.push(path.dirname(wt));
    await addWorktree(repo, wt, "foundry/demo");
    expect(await branchExists(repo, "foundry/demo")).toBe(true);
    expect(fs.existsSync(path.join(wt, "README.md"))).toBe(true);

    const draftSha = await commitFile(wt, "intent/demo/intent.md", "# Intent", {
      message: "foundry(intent): draft v1",
      author: { name: "Agent Foundry", email: "foundry@localhost" },
      trailers: { "Foundry-Work-Item": "demo", "Foundry-Agent": "intake" },
    });
    expect(draftSha).toMatch(/^[0-9a-f]{40}$/);
    expect(fs.readFileSync(path.join(wt, "intent/demo/intent.md"), "utf8")).toBe("# Intent\n");

    const approvalSha = await commitEmpty(wt, {
      message: "foundry(intent): accepted v1",
      author: { name: "Ada Lovelace", email: "ada@example.com" },
      trailers: {
        "Approved-by": "Ada Lovelace <ada@example.com>",
        "Approver-Role": "product-owner",
      },
    });
    expect(approvalSha).not.toBe(draftSha);

    const history = await log(wt, 3);
    expect(history).toContain("Approved-by: Ada Lovelace <ada@example.com>");
    expect(history).toContain("Approver-Role: product-owner");
    expect(history).toContain("Foundry-Agent: intake");
    // Approval authored by the human, committed by Foundry.
    expect(history.split("---")[0]).toContain("Ada Lovelace <ada@example.com>\nAgent Foundry");

    // The main checkout is untouched.
    expect(fs.existsSync(path.join(repo, "intent"))).toBe(false);
  });

  it("commits only the given path", async () => {
    fs.writeFileSync(path.join(repo, "src", "a.js"), "export const a = 2;\n");
    await commitFile(repo, "notes/x.md", "x", {
      message: "add note",
      author: { name: "Agent Foundry", email: "foundry@localhost" },
    });
    const status = execFileSync("git", ["status", "--porcelain"], { cwd: repo }).toString();
    expect(status).toContain("M src/a.js");
  });

  it("refuses to write outside the worktree", async () => {
    await expect(
      commitFile(repo, "../escape.md", "x", {
        message: "nope",
        author: { name: "a", email: "a@a" },
      }),
    ).rejects.toThrow(/outside the worktree/);
  });
});
