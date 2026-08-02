<div align="center">

# Buddy

### Engineer agent workflows once. Run them deterministically.

[![Status](https://img.shields.io/badge/status-early%20development-f59e0b?style=flat-square)](#project-status)
[![Runtime](https://img.shields.io/badge/runtime-Bun-fbf0df?style=flat-square&logo=bun&logoColor=000)](https://bun.sh)
[![Language](https://img.shields.io/badge/language-TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Powered by Pi](https://img.shields.io/badge/powered%20by-Pi-8b5cf6?style=flat-square)](https://github.com/badlogic/pi-mono)

A local-first CLI and TUI for building reusable, file-defined DAG workflows from isolated AI agents.

[Philosophy](#graph-engineering) · [Quick start](#quick-start) · [How it works](#how-it-works) · [CLI](#two-ways-to-run) · [Docs](docs/README.md) · [Design](docs/graph-engineering-design.md)

</div>

---

## Graph Engineering

Buddy is built around **Graph Engineering**: recurring, complex work should be designed ahead of time as a validated, versioned Graph, then executed by a deterministic runtime. A Graph is not improvised from every new prompt. It is an existing workflow whose nodes, dependencies, agents, permissions, and prompts have already been engineered.

Authoring and execution are deliberately separate:

1. **Engineer** — a developer, optionally assisted by a coding agent, creates and validates reusable Agent and Graph definitions through the CLI.
2. **Install** — Buddy stores those definitions as fixed, inspectable files.
3. **Run** — a user or automation selects an existing Graph and supplies inputs.
4. **Observe and decide** — Buddy shows the frozen request, Tool evidence, artifacts, final conclusions, reviewer recommendation, and durable human approval.

Natural language may eventually help select or trigger an existing Graph, but it does not redesign the workflow at runtime. **Flexibility belongs to engineering; determinism belongs to execution.**

## Why Buddy?

| Principle | What it means |
| --- | --- |
| **Fixed Graphs** | Workflows are validated DAG definitions, not runtime improvisations. |
| **Reusable Agents** | Global Agent definitions can serve many Graphs while Nodes define the task at hand. |
| **Deterministic control** | The scheduler—not an LLM—owns transitions, retries, failure, and completion. |
| **Artifact-first handoff** | Nodes communicate through immutable files and structured manifests, not private conversations. |
| **Isolated attempts** | Every attempt receives frozen inputs and its own workspace, outbox, outputs, logs, and session. |
| **Local-first state** | Definitions live on disk; runtime state lives in SQLite; both remain inspectable. |
| **Human approval** | Explicit Gate Nodes can pause between Agent stages; optional final approval remains audited and durable. |
| **One core, two clients** | Humans use the full-screen TUI; scripts and coding agents use commands and JSON. |

## How it works

```mermaid
flowchart LR
    subgraph Engineering
        H[Developer / Coding Agent] --> CLI[Buddy CLI]
        CLI --> D[Validated Graph & Agent files]
    end

    subgraph Execution
        TUI[TUI] --> CORE[Application Core]
        JSON[Commands / JSON] --> CORE
        D --> CORE
        CORE --> S[Deterministic Scheduler]
        S --> W1[Isolated Pi Worker]
        S --> W2[Isolated Pi Worker]
        W1 --> A[Verified Artifacts]
        W2 --> A
        S --> DB[(SQLite state)]
    end
```

Each Node runs a reusable Agent through Buddy's embedded Pi SDK; users do not need a separate Pi installation. The SDK's version-matched default coding prompt is preserved, then the Agent's `SYSTEM.md` and Buddy submission protocol are appended. Tools, Skills, models, and credentials are controlled under `~/.buddy` without implicitly scanning `~/.pi`. The Agent must finish with `graph_submit`; a normal model response or process exit is not success. Buddy verifies submitted files, generates SHA-256 artifact manifests, commits state, and only then unlocks downstream Nodes.

## Project status

> [!WARNING]
> Buddy is in early development. The core authoring, DAG execution, isolated worker, artifact, SQLite, TUI, and command interfaces exist, but interfaces may change before the first stable release.

## Quick start

For repository-owned definitions, run `buddy init --project`. Buddy reads the nearest project `.buddy` first and falls back to global definitions; runtime state and credentials always stay in `BUDDY_HOME`/`~/.buddy`. Inspect this with `buddy context --json`. See [Project scope](docs/project-scope.md).

### Requirements

- [Bun](https://bun.sh/) 1.x
- Credentials for a model provider supported by Pi

### Build and install

```bash
git clone git@github.com:HelloAnner/buddy.git
cd buddy
bun install
make install
buddy init
```

`make install` runs checks and tests, builds Buddy, and installs it under `~/.local`. Ensure `~/.local/bin` is in your `PATH`. Use `PREFIX=/path` to choose another location.

Buddy accepts normal provider environment variables and stores its own credentials under `~/.buddy/runtime/pi`. Existing Pi credentials can optionally be imported once for development; Buddy does not read `~/.pi` during normal execution:

```bash
buddy auth import-pi
```

### Install the example workflow

```bash
buddy skill create --file examples/skills/concise-review/SKILL.md
buddy agent create --file examples/developer/agent.json
buddy agent create --file examples/reviewer/agent.json
buddy workflow create --file examples/develop-and-review/graph.json
```

Run it interactively:

```bash
buddy
# or skip the selector
buddy run develop-and-review
```

Run the same fixed Graph from automation:

```bash
buddy run develop-and-review --no-ui --json \
  --value 'task=Write a small TypeScript example'
```

## Two ways to run

### Full-screen TUI

```bash
buddy                         # select an installed Workflow
buddy run <workflow>          # open its input form and Run Center
buddy attach <run-id>         # reopen an existing Run
```

The Run Center focuses on one Run: DAG state, current activity, attempts, failures, and deliverables. It is an execution interface—not a conversational workflow builder.

### Commands and JSON

```bash
buddy run <workflow> --no-ui --value key=value --file spec=./spec.md
buddy runs <workflow> --status RUNNING --json
buddy inspect <run-id> --json
buddy result <run-id>
buddy logs <run-id> --follow
buddy evidence <run-id> --node review --json
buddy artifacts <run-id>
buddy artifact <run-id> review/review --output review.md
buddy verify <run-id>
buddy resume <run-id> --json
buddy approve <run-id> --comment "Evidence reviewed"
```

This interface is intended for shell scripts, CI, coding agents, and future clients. Both modes use the same application core and runtime state.

## Define a Graph

Buddy definitions are plain JSON validated against generated JSON Schemas.

```json
{
  "id": "develop-and-review",
  "name": "Develop and Review",
  "version": "1.0.0",
  "inputs": {
    "task": { "type": "string", "required": true }
  },
  "nodes": {
    "develop": {
      "agent": "developer",
      "prompt": "./prompts/develop.md"
    },
    "review": {
      "agent": "reviewer",
      "prompt": "./prompts/review.md",
      "dependsOn": ["develop"]
    },
    "approve-review": {
      "type": "approval",
      "title": "Confirm the report before implementation",
      "dependsOn": ["review"]
    }
  }
}
```

```bash
buddy workflow validate ./graph.json
buddy workflow create --file ./graph.json
```

Use the built-in, machine-readable guidance when authoring definitions:

```bash
buddy help ai
buddy help --json
buddy tool help
buddy skill help
buddy agent help
buddy workflow help
buddy schema
```

## Runtime model

```text
~/.buddy/
├── definitions/       # Graphs, Agents, Skills, and Tools
├── schemas/           # Generated JSON Schemas
└── runtime/
    ├── state.db       # Runs, Nodes, Attempts, Artifacts, Events
    └── runs/<id>/
        ├── snapshot/  # Frozen executable definitions
        ├── inputs/    # Imported, frozen Run inputs
        ├── nodes/     # Isolated attempt directories
        └── deliverables/
```

Set `BUDDY_HOME` to use a different location.

## Development

```bash
bun run check
bun test
bun run build
```

The full architecture and decisions are documented in [`docs/graph-engineering-design.md`](docs/graph-engineering-design.md). Current shipped and deferred behavior is tracked in [`docs/implementation-status.md`](docs/implementation-status.md).

## Contributing

Issues and pull requests are welcome while the design evolves. Keep changes focused, include the smallest useful test for non-trivial logic, and run the checks above before submitting.

---

<div align="center">

**Buddy turns engineered agent systems into repeatable terminal workflows.**

</div>
