# Agent Foundry

A local app that runs the **AI-native SDLC** from Anthropic's
[playbook](https://claude.com/resources/articles/the-ai-native-sdlc-playbook) with temporary
Claude Code agents. You describe a change in your own words. Agents take it through intent,
product design, architecture, plan, build, test and review on a branch of its own, and a human
approves every stage.
The branch's git history is the audit trail.

Each agent is a `.claude/agents/<name>.md` file in the native Claude Code format. The server runs
it through the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk), which starts the
`claude` CLI, and the UI shows live what it does and what it costs.

## The pipeline

```
idea ─▶ intent ─▶ spec ─▶ architecture ─▶ plan ─▶ build ─▶ test ─▶ review ─▶ merge / PR
          ▲         ▲          ▲             ▲        ▲        │        │
        gate      gate       gate          gate       └─ rework┴────────┘
                                                   (failed checks, requested changes)

incident on shipped work ─▶ new linked work item (Maintain)
```

| Stage          | Agent         | Commits                           | Gate          |
| -------------- | ------------- | --------------------------------- | ------------- |
| Plan           | `intake`      | `intent/<slug>/intent.md`         | product owner |
| Product design | `designer`    | `spec.md`                         | product owner |
| Architecture   | `architect`   | `architecture.md`                 | tech lead     |
| Build plan     | `planner`     | `plan.md`                         | engineer      |
| Build          | `implementer` | the code changes + `build.md`     | — (auto)      |
| Test           | `verifier`    | `test-report.md` (pass/fail)      | tech lead     |
| Review         | `reviewer`    | `review.md` (pass/fail) + `pr.md` | code owner    |
| Done           | —             | merge commit, or a GitHub PR      | —             |

- **Product design and architecture are separate.** The `designer` writes what users get and
  how it behaves (requirements, user experience, acceptance criteria) for the product owner.
  The `architect` then writes how the system builds it (components, data, interfaces,
  decisions) for the tech lead. The planner follows the accepted architecture.
- **One branch and worktree per work item.** `foundry/<slug>` is created from the repo's
  current HEAD, in `.foundry/worktrees/`. Your checkout is untouched until you press *Merge*.
- **Agents draft, humans decide.** Foundry commits each draft with the agent as author.
  Each decision is an empty commit authored by you (from your `git config`), with the trailers
  `Approved-by` / `Requested-by` / `Rejected-by`, `Approver-Role` and `Foundry-Artifact`.
  Agents never approve anything.
- **Questions and changes keep context.** When an agent asks questions, you answer each one in
  its own field and send them all at once; the reply resumes the same session, and a question
  left blank is left to the agent's judgment. *Request changes* on a document resumes the
  session with your comment. On a test or review gate, *Send back to Build* returns the work
  to the implementer; when the report failed, its findings are sent and a comment is optional.
- **Rework loop.** A failed verification, or a `fail` verdict from the verifier or the reviewer,
  sends the work back to Build on its own (twice at most), and the new build goes through Test
  and Review again. After that, you decide at the gate.
- **Comments on passages.** While a gate is open, select text in the document to comment on
  it. The comments are kept as drafts (they survive a reload), listed in the gate panel, and
  sent with your decision: each one quotes the passage, so the agent knows what to change.
- **Verification.** The Test stage runs the repository's verification command before the
  verifier agent reads the result. The command comes from `foundry.json`
  (`{"setup": "npm ci", "verify": "npm test", "verifyTimeoutSec": 600}`) or, without it, from a
  real `test` script in `package.json`. Foundry reads it from the **base commit**, so the
  implementer cannot weaken its own checks. Failures go back to the implementer automatically,
  up to twice, before a human sees the report.
- **Structured answers.** Stage agents answer with JSON (SDK `outputFormat`): either
  questions, or the full document plus a verdict. Foundry writes and commits the file. An
  agent that fails to answer properly fails the stage, and its message is shown with a *Retry*
  button. Free text is never committed as a document.

## Requirements

- Node ≥ 20, npm, git
- The `claude` CLI installed and signed in: runs use your Claude Code login
- Optional: the GitHub CLI `gh`, for *Push & open GitHub PR*. Without it, merge locally.

## Run

```bash
npm install
npm run dev
```

- UI: http://127.0.0.1:5173 (or the port in `PORT`)
- API: http://127.0.0.1:4317

Other commands: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`.

Settings (environment): `FOUNDRY_PORT`, `FOUNDRY_DB` (default `.foundry/foundry.db`),
`FOUNDRY_AGENTS_DIR` (default `.claude/agents`), `FOUNDRY_WORKTREES_DIR`
(default `.foundry/worktrees`), `FOUNDRY_PROJECTS_DIR` (where new repositories are created and
bare repository names are looked up; default: the folder that holds this checkout) and
`FOUNDRY_MAX_CONCURRENT` (agent runs at once, default 3).

## Using it

1. **+ Work item**: describe the change and choose where the code goes:
   - **Leave the repository empty** to start a new project. Foundry creates a git repository
     in the projects folder, named after the title, with a README as its first commit.
   - **Pick an existing repository**: a recent one or one of the projects folder (the chips under
     the field), the path of any folder inside a git repository, or just a repository's name in
     the projects folder. A name that doesn't exist there yet creates that repository.
   - A new repository has no `foundry.json` or `package.json` test script at its first commit,
     so its first work item runs no automatic verification. Commit one to enable it next time.
2. Answer the intake agent's questions if it asks, then read each document and *Accept*,
   *Request changes* (with a comment, or comments on selected passages) or *Reject* at its gate.
   *Waiting on you* in the sidebar counts the items that need you.
3. Follow the agents live in **Activity**, the code in **Changes**, and every commit and
   decision in **Audit trail**.
4. After the code owner accepts, choose **Merge into `<base>`**. The merge only runs when the
   main checkout is on that branch and clean. Or choose **Push & open GitHub PR**.
5. Something broke after shipping? **Report an incident**: it opens a new work item that
   starts from the merged code and gives the intake agent the parent's intent and spec.
6. **Metrics** shows cost and agent time per stage, gate wait times, first-pass acceptance,
   verification pass rate and cycle time.

**Restart from a stage** (Document tab, on the current stage or an earlier one) starts the item
over from there. It stops the agent if one is running, moves the branch back to where that stage
began, and discards the documents, code, approvals and verifications of that stage and every
later one. A commit by you records the restart and its reason, then the stage's agent runs again
in a fresh session. Merged items and items with a pushed PR can't be restarted.

**Delete** (work item header) stops the item's agent if one is running, removes its worktree and
branch, and deletes its runs, documents and approvals. Merged commits and the repository itself
stay; commits that were never merged or pushed are lost. Follow-ups of the item are kept.

**Ad-hoc runs** (sidebar) still start any agent on a folder outside the pipeline. You can
continue the session with follow-up messages.

## Structure

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the parts work together.

```
.claude/agents/              intake, designer, architect, planner, implementer, verifier,
                             reviewer
packages/shared/             zod schemas and types shared by server and UI
apps/server/src/
  runner/sdkExecutor.ts      the only code that talks to the Agent SDK
  runner/guard.ts            checks every tool call (PreToolUse hook)
  runner/runManager.ts       queue, concurrency, stop, session resume, persistence
  workflow/stages.ts         stage definitions, prompts, output schema
  workflow/service.ts        the stage machine: gates, rework, merge, incidents
  workflow/verify.ts         verification command (read from the base commit)
  workflow/metrics.ts        delivery metrics
  git.ts                     worktrees, commits with trailers, diff, merge, PR
  db.ts                      SQLite with numbered migrations
  app.ts                     REST + WebSocket
apps/web/src/                React UI: work items, gates, diff, audit trail, metrics
```

## Agents

```markdown
---
name: tester
description: Writes the missing tests for a module.
tools: Read, Glob, Grep, Edit, Write, Bash
model: sonnet          # alias or id; "inherit" = the CLI default
maxTurns: 40           # Foundry field, default 40
maxBudgetUsd: 2        # Foundry field, default 2: the run stops beyond this spend
skills: all            # optional: the repo's skills (all, or a list of names)
---

System prompt…
```

Agents are re-read on every request, so no restart is needed. The pipeline uses the six stage
agents by name (see `workflow/stages.ts`). Change their prompts to fit your team, and keep the
JSON contract described in each one.

## Security

- The server and UI listen only on `127.0.0.1`.
- An agent sees **only** its own `tools`, plus `Skill` when it has skills and
  `StructuredOutput` for stage answers. It inherits no MCP servers (no `.mcp.json`, no plugins,
  no claude.ai connectors) and none of your global settings (`settingSources: project, local`).
- Every tool call goes through the guard. Reads and writes must stay inside the worktree.
  Bash refuses `sudo`, `rm -rf` on `/` or the home folder, `curl | sh`, `chmod 777`, and any
  git command that commits, pushes or switches branches: Foundry does those.
- This is a **best-effort safety net, not a sandbox**. A Bash command can still reach outside
  the worktree, so run Foundry on repositories you trust, or inside a container or VM.
- Only the implementer can edit files. Every other stage agent is read-only.

## Known limits

- A run stopped midway has no recorded cost: the SDK reports cost only in the final result.
- A server restart marks running work as failed. Use *Retry* to restart the stage.
- One local user: approvals use the git identity of the target repo, and the role is the
  stage's (there are no accounts).
- The HTTP tests start a real server instead of `fastify.inject()`, which fails to load on
  Node < 22.12 (it needs an ESM-only dependency).
