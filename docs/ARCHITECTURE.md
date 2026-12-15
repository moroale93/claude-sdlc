# Architecture

Agent Foundry is a local, single-user web app. It runs the stages of Anthropic's
[AI-native SDLC playbook](https://claude.com/resources/articles/the-ai-native-sdlc-playbook) with
temporary Claude Code agents. A human approves the output of each stage, and git records every
draft and decision.

This document describes how the pieces fit together. For setup and usage see the
[README](../README.md); for working conventions see [CLAUDE.md](../CLAUDE.md).

> A Claude Code Stop hook (`.claude/hooks/architecture-doc.mjs`) asks for this document to be
> reviewed whenever a session changes architecture-relevant code. Keep it accurate.

## System overview

```mermaid
flowchart LR
  subgraph Browser
    UI["apps/web<br/>React + Vite"]
  end
  subgraph Server["apps/server (Fastify, 127.0.0.1:4317)"]
    API["app.ts<br/>REST + WebSocket"]
    WF["workflow/service.ts<br/>stage machine"]
    RM["runner/runManager.ts<br/>queue + persistence"]
    EX["runner/sdkExecutor.ts"]
    GIT["git.ts"]
    DB[("SQLite<br/>.foundry/foundry.db")]
    BUS["bus.ts<br/>EventBus"]
  end
  CLI["claude CLI<br/>(via Agent SDK)"]
  REPO[("Target git repo<br/>+ worktrees")]
  AG[".claude/agents/*.md"]

  UI -- "HTTP /api" --> API
  BUS -- "WS /api/ws" --> UI
  API --> WF
  API --> RM
  WF --> RM
  WF --> GIT
  RM --> EX
  EX --> CLI
  CLI -- "tools in worktree" --> REPO
  GIT --> REPO
  WF --> DB
  RM --> DB
  RM --> BUS
  WF --> BUS
  AG -. "re-read per request" .-> RM
```

| Package           | Role                                                                       |
| ----------------- | -------------------------------------------------------------------------- |
| `packages/shared` | zod schemas and derived types: the contract between server and web.        |
| `apps/server`     | Fastify 5 API, workflow engine, agent runner, git integration, SQLite.     |
| `apps/web`        | React 18 UI: work items, gates, live agent timeline, diff, audit, metrics. |

The server imports `@foundry/shared` from its compiled `dist`. The web app and the tests use the
sources.

## Two kinds of work

- **Ad-hoc runs**: one agent, one prompt and one folder, with no pipeline. They are handled
  entirely by `RunManager`. They're useful for trying out an agent.
- **Work items**: a change that goes through the pipeline. `WorkflowService` owns them and
  starts a run for each stage.

Both use the same runner. A work item's runs are ordinary runs tagged with `work_item_id`,
`stage` and, for a resumed session, `parent_run_id`.

## Agent execution (`apps/server/src/runner/`)

```mermaid
sequenceDiagram
  participant C as Caller (API / WorkflowService)
  participant RM as RunManager
  participant EX as SdkExecutor
  participant SDK as Agent SDK / claude CLI
  participant G as guard.ts (PreToolUse)
  participant DB as SQLite
  participant B as EventBus

  C->>RM: create(request, {workItemId, stage, resume, outputSchema})
  RM->>DB: insert run (queued)
  RM->>RM: wait for a slot (FOUNDRY_MAX_CONCURRENT)
  RM->>EX: execute(agent, prompt, cwd, abort, resume)
  EX->>SDK: query(options)
  loop each SDK message
    SDK->>G: tool call?
    G-->>SDK: allow / deny
    SDK-->>EX: message
    EX-->>RM: normalized AgentEvent
    RM->>DB: append event
    RM->>B: publish {type: "event"}
  end
  RM->>DB: final status, cost, tokens, session id
  RM->>C: onFinished(run, result)
```

- **`registry.ts`** loads the `.claude/agents/*.md` files (frontmatter plus a system prompt). It
  reads them again on every request, so edits apply without a restart. Foundry adds the
  frontmatter fields `maxTurns`, `maxBudgetUsd` and `skills`.
- **`executor.ts`** defines the `Executor` interface. **`sdkExecutor.ts`** is its only real
  implementation and the only code that imports the SDK. Tests swap in scripted executors.
- **SDK options** are chosen for isolation:
  - `settingSources: ["project","local"]`, so no user-level settings;
  - `strictMcpConfig` with no MCP servers, and claude.ai connectors disabled;
  - `permissionMode: "dontAsk"`;
  - only the agent's own `tools`, plus `Skill` when it has skills and `StructuredOutput` when
    an output schema is set;
  - the env marker `FOUNDRY_AGENT=1`, so project hooks can tell an agent run from a human
    session.
- **`guard.ts`** runs as a PreToolUse hook. It keeps file paths inside the run's folder. It
  refuses dangerous Bash (`sudo`, `rm -rf` on `/` or home, `curl | sh`, `chmod 777`) and any
  git command that commits, pushes, switches, resets, rebases, merges or edits worktrees and
  branches. Foundry does those itself. This is best-effort, not a sandbox.
- **`normalize.ts`** maps SDK messages to Foundry's `AgentEvent` union: `init`, `text`,
  `tool_use`, `tool_result`, `permission_denied`, `result`, `error`. The `result` event carries
  `structuredOutput`.
- **`runManager.ts`** owns the queue, stopping (`AbortController`), resuming (`resume: sessionId`
  for replies and rework) and persistence. Listeners registered with `onFinished` get each final
  run. `recoverInterrupted()` marks runs left `running` by a crash as failed.

## The pipeline (`apps/server/src/workflow/`)

```mermaid
flowchart TB
  subgraph Documents["Documents: read-only agents"]
    direction LR
    I["<b>Plan</b><br/>intake<br/>intent.md"] -- "product owner" --> S["<b>Product design</b><br/>designer<br/>spec.md"]
    S -- "product owner" --> A["<b>Architecture</b><br/>architect<br/>architecture.md"]
    A -- "tech lead" --> P["<b>Build plan</b><br/>planner<br/>plan.md"]
  end
  subgraph Delivery["Delivery: code on the work item's branch"]
    direction LR
    B["<b>Build</b><br/>implementer<br/>code + build.md"] -- "automatic" --> T["<b>Test</b><br/>verify command<br/>+ verifier"]
    T -- "tech lead" --> R["<b>Review</b><br/>reviewer<br/>review.md + pr.md"]
    R -- "code owner" --> D(["<b>Done</b><br/>merge or PR"])
    T -. "fail: auto-rework" .-> B
    R -. "fail: auto-rework, or changes" .-> B
  end
  Documents -- "engineer accepts plan.md" --> Delivery
```

Each arrow label is the gate role that approves the stage before it. Dotted arrows send the work
back to the implementer: a failed verification command, or a `fail` verdict from the verifier or
the reviewer, does so on its own, up to `MAX_AUTO_REWORK` times (one budget for both stages), and
sending back at the Test or Review gate does so too. The reworked build then goes through Test
and Review again.

`stages.ts` holds the static definition, `STAGE_DEFS`:

| Stage          | Label          | Agent         | Artifact (`intent/<slug>/`)     | Gate role     | Next         |
| -------------- | -------------- | ------------- | ------------------------------- | ------------- | ------------ |
| `intent`       | Plan           | `intake`      | `intent.md`                     | product-owner | spec         |
| `spec`         | Product design | `designer`    | `spec.md`                       | product-owner | architecture |
| `architecture` | Architecture   | `architect`   | `architecture.md`               | tech-lead     | plan         |
| `plan`         | Build plan     | `planner`     | `plan.md`                       | engineer      | build        |
| `build`        | Build          | `implementer` | code + `build.md`               | — (auto)      | test         |
| `test`         | Test           | `verifier`    | `test-report.md` (verdict)      | tech-lead     | review       |
| `review`       | Review         | `reviewer`    | `review.md` (verdict) + `pr.md` | code-owner    | done         |

Design is split in two stages with separate owners. `spec` is the **product design**: the
`designer` writes requirements, the user experience and acceptance criteria, and the product
owner approves them. `architecture` is the **technical design**: the `architect` reads the
accepted spec and writes components, data, interfaces and decisions, and the tech lead approves
them. The planner, implementer, verifier and reviewer read both. Items created before the split
keep their stage. One that was already past `spec` has no `architecture.md`.

### Work item states

```mermaid
stateDiagram-v2
  [*] --> drafting: create
  drafting --> needs_input: agent asked questions
  needs_input --> drafting: human reply (resumes session)
  drafting --> awaiting_approval: draft committed
  drafting --> drafting: build → test, or auto-rework
  drafting --> failed: run failed / no structured output / server restart
  failed --> drafting: retry
  awaiting_approval --> drafting: accept → next stage, or request changes
  awaiting_approval --> rejected: reject
  awaiting_approval --> done: accept at review
  done --> merged: merge
  merged --> [*]
```

`stage` and `status` are separate fields on the item. `status` is one of `drafting`,
`needs_input`, `awaiting_approval`, `done`, `merged`, `rejected` or `failed`. `stage` says where
the item is in the pipeline. Two actions leave this diagram: **restart** moves any state except
`merged` back to `drafting`, and **delete** removes the item.

### Restart from a stage

**`restart`** starts an item over from its current stage or an earlier one. Restarting from
Architecture, for example:

```mermaid
gitGraph
  commit id: "base"
  branch foundry/slug
  commit id: "intent.md"
  commit id: "accept intent"
  commit id: "spec.md"
  commit id: "accept spec" type: HIGHLIGHT tag: "Architecture began here"
  branch discarded
  commit id: "architecture.md"
  commit id: "accept architecture"
  commit id: "plan.md"
  commit id: "... old head"
  checkout foundry/slug
  commit id: "restarted from Architecture"
  commit id: "architecture.md (new)"
```

- **Where the branch goes back to**: `baseSha` for Plan, the latest accept of the previous stage
  otherwise, or the build commit for Test, since Build has no gate. The worktree is reset there
  and untracked files are cleaned.
- **What is recorded**: an empty commit by the human with the reason and the old head
  (`Foundry-Discarded`).
- **What is deleted**: the artifacts and gates of the stage and every later one, and the
  verifications when Test is among them. Runs stay, for history and cost, and `buildAttempts`
  resets when Build is discarded.
- **Runs in flight** are stopped first, like `delete`, and marked superseded, so
  `onRunFinished` ignores their late result. The stage then runs in a fresh session.
- **Refused** for merged items and items with a pull request, because the pushed branch would
  diverge, and while the verification command runs.

### Delete

**`delete`** removes an item in any state. It first stops the item's active runs and waits up to
10 s for them to end. It refuses while the verification command runs, because that can't be
interrupted. Then it removes the worktree and branch, deletes the item's runs (with their
events), documents, gates and verifications, unlinks its follow-ups, and publishes
`workItemDeleted`. The repository is never deleted.

### Creating a work item (`create`, `repos.ts`)

```mermaid
flowchart TD
  R{"repo field"} -- "empty" --> N1["new repository in FOUNDRY_PROJECTS_DIR,<br/>named after the title (-2, -3… if taken)"]
  R -- "bare name" --> E{"folder exists in<br/>the projects folder?"}
  E -- "yes" --> X["that existing repository"]
  E -- "no" --> N2["new repository with that name"]
  R -- "path: absolute, ~/…,<br/>or relative to the projects folder" --> X
  N1 --> I["git.initRepo: main + README<br/>(intake is told the project is new)"]
  N2 --> I
  I --> W
  X --> W["worktree .foundry/worktrees/&lt;repo&gt;-&lt;slug&gt;<br/>on branch foundry/&lt;slug&gt;"]
  W --> S["start the intent stage"]
```

`create` also records the base branch and commit. If a step fails, it removes the worktree, and
the repository if it created it.

### How a stage runs (`service.ts`)

```mermaid
flowchart TD
  ST["startStage<br/>prompt + accepted documents"] --> RUN["agent run<br/>(STAGE_OUTPUT_SCHEMA)"]
  RUN -- "invalid" --> F["failed"]
  F -- "retry: fresh session" --> RUN
  RUN -- "questions" --> Q["needs_input"]
  Q -- "reply: same session" --> RUN
  RUN -- "draft" --> G["document committed<br/>awaiting_approval"]
  G -- "request changes:<br/>same session" --> RUN
  G -- "accept" --> NX["next stage<br/>(done after review)"]
  G -- "reject" --> RJ["rejected"]
```

- **`startStage`** sends the previously accepted documents and, for incidents, the parent's
  intent, spec and architecture.
- **`onRunFinished`** reads the answer with `parseStageOutput`. A failed item shows the agent's
  last message.
- **Build** has no gate: Foundry commits every worktree change together with `build.md`, then
  goes straight to Test.
- **Test** (`runTest`) runs the verification command, then the verifier. A failed command or a
  `fail` verdict resumes the implementer's session, up to `MAX_AUTO_REWORK` times. After that,
  a human decides.
- **Review**: a `fail` verdict from the reviewer also resumes the implementer with the review,
  sharing the same budget (`buildAttempts`); the new build goes through Test and Review again.
- **`reply`** takes one answer per pending question (`WorkItemReplyRequest.answers`, in order)
  and/or a free message. `answersPrompt` pairs each question with its answer and tells the agent
  to decide, and state its assumption, for any left blank.
- **`gate`** records each decision as an empty commit and in the `gates` table. The request can
  carry `annotations`, comments on quoted passages of the document. `reviewFeedback` merges
  them with the general comment into one text, which is recorded as the gate's comment (and in
  the commit message) and sent to the agent. "changes" and "reject" need a comment or an
  annotation, except "changes" at Test or Review on a `fail` report: the report's findings
  (`withFindings`) are what the implementer gets. At Test and Review, requested changes go to
  the implementer, not to the stage's own agent.
- **Done**: **`merge`** runs `git merge --no-ff` in the main checkout, only when it is on the base
  branch and clean. **`pullRequest`** pushes the branch and opens a PR with `gh`, with `pr.md` as
  the body.
- **`incident`** creates a child work item (`parentId`) that starts from the merged code, with
  the parent's documents in its intake prompt.
- **`recoverInterrupted`** runs at startup and fails any item whose stage was interrupted.

### Structured stage output

Every stage agent ends with a JSON answer delivered through the CLI's `StructuredOutput` tool:

```text
{ status: "questions" | "draft", document, questions[], concerns[], verdict: "pass" | "fail" | "none" }
```

Foundry, not the agent, writes and commits the file. Plain text is never committed as a
document.

### Verification (`verify.ts`)

`loadVerifyConfig(repo, baseSha)` reads `foundry.json` (`{setup?, verify, verifyTimeoutSec?}`). If
there isn't one, it uses a real `test` script from `package.json`. It reads both **at the base
commit**, so the implementer cannot weaken its own checks. `runCommand` runs the command in a
detached process group with a timeout and keeps the tail of the output.

## Git as the audit trail (`git.ts`)

| Commit        | Author                        | Content / trailers                                                                        |
| ------------- | ----------------------------- | ----------------------------------------------------------------------------------------- |
| Agent draft   | `Agent Foundry (<agent>)`     | the artifact; `Foundry-Agent`, `Foundry-Work-Item`, `Foundry-Artifact`, `Foundry-Verdict` |
| Build         | `Agent Foundry (implementer)` | code changes + `build.md`                                                                 |
| Gate decision | the human (from `git config`) | empty; `Approved-by` / `Requested-by` / `Rejected-by`, `Approver-Role`                    |
| Restart       | the human                     | empty; `Restarted-by`, `Foundry-Restart-From`, `Foundry-Discarded` (old head, stages)     |
| Merge         | the human                     | `--no-ff` merge into the base branch                                                      |
| New repo      | `Agent Foundry`               | `README.md`, the first commit of a repository Foundry created (`initRepo`)                |

- Every Foundry commit sets committer `Agent Foundry` and `-c commit.gpgsign=false`.
- `commitFiles` refuses paths outside the worktree.
- `diff` and `changedFiles` compare against the base commit and leave out `intent/`, so the
  Changes view shows only code.

## Persistence (`db.ts`, `workflow/store.ts`)

SQLite at `.foundry/foundry.db` (better-sqlite3, synchronous), with numbered, append-only
`MIGRATIONS`:

| Table           | Holds                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `runs`          | every agent run: agent, prompt, cwd, status, cost, tokens, session id, work item / stage / parent run                      |
| `events`        | the normalized `AgentEvent` stream of each run                                                                             |
| `work_items`    | slug, repo, branch, worktree, base branch and commit, stage, status, questions, rework count, merge commit, PR URL, parent |
| `artifacts`     | every version of every stage document, with commit and verdict                                                             |
| `gates`         | every human decision: stage, version, decision, comment, approver, role, commit                                            |
| `verifications` | each verification command run: attempt, command, exit code, output tail                                                    |

```mermaid
erDiagram
  work_items ||--o{ runs : "work_item_id"
  work_items ||--o{ artifacts : "cascade"
  work_items ||--o{ gates : "cascade"
  work_items ||--o{ verifications : "cascade"
  work_items |o--o{ work_items : "parent_id (incident)"
  runs ||--o{ events : "cascade"
  runs |o--o{ runs : "parent_run_id"
```

`RunRepo` (db.ts) and `WorkItemStore` (store.ts) are thin repositories over these tables.
`metrics.ts` computes per-stage cost, agent time, gate wait, first-pass acceptance,
verification pass rate and cycle time from them.

## API and live updates (`app.ts`, `bus.ts`)

- **REST**, under `/api`:
  - `health` and `agents`;
  - `runs`: list, create, get, `stop`, `reply`;
  - `work-items`: list, create, get, delete, `diff`, `gate`, `reply`, `retry`, `restart`,
    `merge`, `pull-request`, `incident`;
  - `repos`: repositories to offer for a new work item (used ones, most recent first, then the
    git repositories in the projects folder);
  - `metrics`.
- **Errors**: zod errors → 400, `NotFoundError` → 404, `ConflictError` → 409.
- **WebSocket `/api/ws`**: the in-process `EventBus` pushes `WsMessage`s (`run`, `event`,
  `workItem`, `workItemDeleted`) to every connected client.
- **Web side**: `useFoundry.ts` keeps live state from these messages and fetches item details on
  demand through `api.ts`.

A gate decision, end to end:

```mermaid
sequenceDiagram
  participant UI as Web (api.ts / useFoundry.ts)
  participant API as app.ts
  participant WF as WorkflowService
  participant B as EventBus
  UI->>API: POST /api/work-items/:id/gate
  API->>WF: gate(id, decision)
  WF->>WF: empty commit + gates row, start next stage
  WF->>B: publish workItem
  API-->>UI: 200 updated item
  B-->>UI: WS {type: "workItem"} (every open tab)
  UI->>API: GET /api/work-items/:id (details, on demand)
  Note over WF,B: the next stage's run then streams<br/>{type: "run"} and {type: "event"} messages
```

## Web UI (`apps/web/src/`)

- **`App.tsx`** switches between views: new work item, work item, new run, run, metrics. A dark
  sidebar holds the navigation, the work items, the ad-hoc runs and the connection status.
- **`index.css`** holds the theme (a `brand` indigo on slate neutrals) and the shared component
  classes (`card`, `btn-*`, `field`, `pill`, `callout`, `eyebrow`); status colors live in
  `format.ts`.
- **`WorkItemForm.tsx`** takes the request, an optional title and an optional repository. Chips
  and a datalist come from `GET /api/repos`, and a hint repeats the server's rule (new project,
  existing repository, or a new repository with that name).
- **`WorkItemView.tsx`** has four parts:
  - the header, with a Delete button that asks for confirmation first;
  - the stepper;
  - the action panel for the current status: questions (one answer field each, sent together),
    gate (with the list of draft comments on the document), retry, merge or PR, incident;
  - the tabs: Document (all versions, with a "Restart from" bar on the current and earlier
    stages), Changes (diff), Activity (live runs), Audit trail (commits and decisions).
- **`RunView.tsx` / `Timeline.tsx`** render an agent's event stream live. They are used on their
  own for ad-hoc runs and embedded in Activity.
- **`Markdown.tsx`** is a small, safe Markdown renderer for agent documents. It doesn't render
  raw HTML. A ` ```mermaid ` block goes to **`MermaidDiagram.tsx`** instead, which loads Mermaid
  on first use (a separate chunk) and draws the diagram as SVG with `securityLevel: "strict"`.
  If the diagram doesn't parse, it shows the source and the error. The `architect` must include
  diagrams (always a component diagram, plus sequence, ER or state diagrams when they apply),
  and the architecture stage prompt reminds it. The `designer` draws a flowchart for branching
  user flows.
- **Review comments**: while a gate is open, `DocumentPanel` makes the latest version of that
  stage's document selectable. Selecting text shows a "Comment" button. **`reviewNotes.ts`**
  (`useReviewNotes`) keeps the drafts per item, stage and version in `localStorage`, so a
  reload keeps them, and clears them once the decision is sent. Commented passages are
  highlighted with the CSS Custom Highlight API, where the browser has it.

## Security model

- The server and Vite listen on `127.0.0.1` only.
- There are no accounts. Approvals use the target repo's git identity, and the role comes from
  the stage.
- Agents are limited by:
  - their tool lists (only `implementer` can edit files);
  - the guard hook;
  - the absence of MCP servers and user settings;
  - per-agent `maxTurns` and `maxBudgetUsd`.
- Agents work in a separate worktree. The main checkout changes only through an explicit human
  merge.
- Outside worktrees, Foundry writes only one thing: new repositories, created in
  `FOUNDRY_PROJECTS_DIR` and never in a folder that already exists. Delete removes worktrees and
  branches, never a repository.
- Agent documents are shown without raw HTML. Mermaid diagrams are the only generated markup,
  drawn in Mermaid's strict mode (sanitized labels, no click handlers or scripts).
- The guard is a safety net, not a sandbox. Run Foundry on repositories you trust, or in a
  container or VM.

## Extension points

- **New or changed agent**: edit `.claude/agents/<name>.md`. A stage agent must keep the JSON
  contract.
- **New stage or gate role**:
  - `STAGE_DEFS`, `DOCUMENT_STAGES` and the prompts in `stages.ts`;
  - the `Stage` enum in `packages/shared`;
  - `STAGES`, `GATE_ROLE` and `STAGE_AGENT` in `apps/web/src/format.ts`;
  - the agent in `.claude/agents/`.
- **New persisted field**: add a new migration in `db.ts`. Never edit an old one. Then update
  the zod schema in `packages/shared` and rebuild it.
- **Another agent backend**: implement `Executor` and wire it in `index.ts`.
