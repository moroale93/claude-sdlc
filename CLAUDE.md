# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Agent Foundry is a local app that runs Anthropic's AI-native SDLC playbook with temporary Claude
Code agents. A work item moves through `intent → spec → architecture → plan → build → test → review → done`
(`spec` is the product design by `designer`, `architecture` the technical design by `architect`).
Each stage is drafted by an agent from `.claude/agents/` and approved by a human at a gate. The
user-facing text (UI, agent prompts, error messages) is in English.

## Commands

```bash
npm install
npm run dev          # builds shared, then server (tsx watch, :4317) + web (vite, :5173, proxies /api)
npm test             # vitest, all workspaces
npx vitest run apps/server/src/workflow/service.test.ts   # one file
npx vitest run -t "merge"                                 # tests whose name matches
npm run typecheck    # shared + server + server test files + web
npm run lint         # eslint .
npm run build
npx prettier --check "apps/**/*.{ts,tsx}" "packages/**/*.ts"
```

- The server imports `@foundry/shared` from its **compiled `dist`**. After changing
  `packages/shared/src/schemas.ts`, run `npm run build -w @foundry/shared`, or the dev server
  crashes on missing exports. Vitest aliases shared to its sources, so tests don't need this.
- Server test files are excluded from `apps/server/tsconfig.json`. They are typechecked by
  `apps/server/tsconfig.test.json`, which `npm run typecheck` runs.

## Architecture

The full description, with diagrams, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Keep it
current: a Stop hook (`.claude/hooks/architecture-doc.mjs`, wired in `.claude/settings.json`) asks
for a review when a session changes architecture-relevant code. Update the doc when the change
alters something it describes; otherwise say it is still accurate. The summary below covers what
you need most often.

npm workspaces:
- `packages/shared`: zod schemas and the types derived from them. This is the API contract
  between server and web.
- `apps/server`: Fastify 5 + `@fastify/websocket` + better-sqlite3.
- `apps/web`: React 18 + Vite + Tailwind v4.

**Agent execution** (`apps/server/src/runner/`):
- `sdkExecutor.ts` is the only file that touches `@anthropic-ai/claude-agent-sdk`. It sits behind
  the `Executor` interface, and tests replace it with scripted executors (see `ScriptedExecutor`
  in `workflow/service.test.ts`).
- Agents run with `settingSources: ["project","local"]`, no MCP servers, `permissionMode:
  "dontAsk"`, and only their own `tools` from their frontmatter.
- When an output schema is set, the CLI adds a `StructuredOutput` tool, so it must stay in
  `allowedTools`.
- `guard.ts` is a PreToolUse hook. It keeps reads and writes inside the run's folder and blocks
  dangerous Bash, including every git command that commits, pushes or switches branches:
  Foundry does those itself.
- `runManager.ts` queues runs (`FOUNDRY_MAX_CONCURRENT`), persists events, resumes sessions
  (replies, rework), and notifies listeners through `onFinished`.

**Workflow** (`apps/server/src/workflow/`):
- `stages.ts` defines, per stage: the agent name, the artifact file, the gate role and the next
  stage. It also holds the prompts and the strict JSON output schema.
- Stage agents answer with structured output: `{status: "questions"|"draft", document,
  questions, concerns, verdict}`. Foundry writes and commits the file. A run without valid
  structured output fails the stage; plain text is never committed as a document.
- `service.ts` (`WorkflowService`) is the state machine:
  - `create` resolves the target repository (`repos.ts`: a path, a bare name in
    `FOUNDRY_PROJECTS_DIR`, or none, which creates a new repository there), then makes a git
    worktree in `.foundry/worktrees/<repo>-<slug>` on branch `foundry/<slug>`;
  - `onRunFinished` advances stages;
  - `gate` records decisions;
  - build moves on to test automatically;
  - a failed verification, or a `fail` verdict at Test or Review, sends the work back to the
    implementer up to `MAX_AUTO_REWORK` times (shared budget); past it, "changes" at that gate
    sends the report's findings without needing a comment;
  - `merge` does a `--no-ff` merge in the main checkout, only when it is on the base branch and
    clean;
  - `incident` creates a child work item;
  - `restart` goes back to the current or an earlier stage: it stops the runs, resets the branch
    to where that stage began, deletes the later documents, gates and verifications, and reruns
    the stage (not for merged items or open PRs);
  - `delete` stops the item's runs, removes its worktree and branch, and its rows (never the
    repository).
- `verify.ts` reads the verification command from `foundry.json` (or the `package.json` test
  script) **at the base commit**, so the implementer can't change its own checks.
- `metrics.ts` computes stage, gate and cost metrics from the store and the runs.

**Git as audit trail** (`git.ts`):
- Agent drafts are committed as `Agent Foundry (<agent>)`.
- Gate decisions are empty commits authored by the human from git config, with
  `Approved-by`/`Requested-by`/`Rejected-by`, `Approver-Role`, `Foundry-Work-Item` and
  `Foundry-Artifact` trailers.
- Every Foundry commit uses `-c commit.gpgsign=false`, because the developer's signing setup
  needs interaction.
- `diff` excludes `intent/`.

**Persistence** (`db.ts`): SQLite at `.foundry/foundry.db`, with numbered `MIGRATIONS`.
Migrations are append-only: never edit one that may already have run (the dev server applies
them on restart). Add a new one instead.

**API** (`app.ts`): REST under `/api` (runs, work items, gates, merge, pull-request, incident,
delete, repos, metrics) plus a WebSocket at `/api/ws` that pushes run events and work-item
updates and deletions.
`useFoundry.ts` in the web app consumes it.

## Agents

`.claude/agents/*.md` use the native Claude Code subagent format. Foundry adds the frontmatter
fields `maxTurns`, `maxBudgetUsd` and `skills`. They are re-read on every request.

The pipeline refers to the seven stage agents by name: `intake`, `designer`, `architect`,
`planner`, `implementer`, `verifier`, `reviewer`. Each agent's prompt describes the JSON contract it must
return. Only `implementer` can edit files.

## Testing notes

- Workflow and git tests create real temporary repos (`testRepo.ts` → `makeRepo()`) and drive
  `WorkflowService` with scripted agents. Nothing calls the real SDK.
- HTTP tests start a real server on a random port, because `fastify.inject()` doesn't load on
  Node < 22.12.
