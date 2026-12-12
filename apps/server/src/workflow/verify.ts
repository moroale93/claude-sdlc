import { spawn } from "node:child_process";
import { showFile } from "../git.js";

/** Repository settings for the Test stage, read from `foundry.json` at the repo root. */
export interface VerifyConfig {
  /** Run once per worktree before the first verification (e.g. `npm ci`). */
  setup?: string;
  /** The verification command: must exit 0 when the change is good. */
  verify: string;
  timeoutSec: number;
}

const DEFAULT_TIMEOUT_SEC = 600;
const NPM_DEFAULT_TEST = 'echo "Error: no test specified" && exit 1';
export const OUTPUT_TAIL_CHARS = 12_000;

/**
 * Reads the verification settings AS OF `baseSha`, never from the worktree: the implementer
 * can edit files in the worktree and must not be able to weaken its own checks.
 * Falls back to `npm test` when package.json defines a real test script.
 */
export async function loadVerifyConfig(
  repo: string,
  baseSha: string,
): Promise<VerifyConfig | null> {
  const raw = await showFile(repo, baseSha, "foundry.json");
  if (raw !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("foundry.json is not valid JSON");
    }
    const cfg = (parsed ?? {}) as Record<string, unknown>;
    if (typeof cfg.verify === "string" && cfg.verify.trim()) {
      return {
        verify: cfg.verify,
        setup: typeof cfg.setup === "string" && cfg.setup.trim() ? cfg.setup : undefined,
        timeoutSec:
          typeof cfg.verifyTimeoutSec === "number" && cfg.verifyTimeoutSec > 0
            ? cfg.verifyTimeoutSec
            : DEFAULT_TIMEOUT_SEC,
      };
    }
  }
  const pkg = await showFile(repo, baseSha, "package.json");
  if (pkg !== null) {
    try {
      const test = (JSON.parse(pkg) as { scripts?: Record<string, string> }).scripts?.test;
      if (test && test.trim() !== NPM_DEFAULT_TEST) {
        return { verify: "npm test", timeoutSec: DEFAULT_TIMEOUT_SEC };
      }
    } catch {
      // not our concern: no verification command
    }
  }
  return null;
}

export interface CommandResult {
  exitCode: number | null;
  output: string;
  durationMs: number;
  timedOut: boolean;
}

/** Runs a repository-defined shell command in `cwd`, keeping the tail of its output. */
export function runCommand(
  command: string,
  cwd: string,
  timeoutSec: number,
): Promise<CommandResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], {
      cwd,
      env: { ...process.env, CI: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true, // own process group, so a timeout kills the whole tree
    });
    let output = "";
    const append = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > OUTPUT_TAIL_CHARS * 2) output = output.slice(-OUTPUT_TAIL_CHARS);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutSec * 1000);
    const finish = (exitCode: number | null, extra = "") => {
      clearTimeout(timer);
      const tail = (output + extra).slice(-OUTPUT_TAIL_CHARS);
      resolve({
        exitCode,
        output: timedOut ? `${tail}\n[killed after ${timeoutSec}s]` : tail,
        durationMs: Date.now() - started,
        timedOut,
      });
    };
    child.on("error", (err) => finish(null, `\n${err.message}`));
    child.on("close", (code) => finish(code));
  });
}
