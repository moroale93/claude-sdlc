import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Test helper: throwaway git repo with one unsigned commit and a local identity. */
export function makeRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "foundry-git-")));
  const run = (...args: string[]) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
  run("init", "-q", "-b", "main");
  run("config", "user.name", "Ada Lovelace");
  run("config", "user.email", "ada@example.com");
  fs.writeFileSync(path.join(dir, "README.md"), "# demo\n");
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "a.js"), "export const a = 1;\n");
  run("add", "-A");
  run("commit", "-qm", "init");
  return dir;
}
