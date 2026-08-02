# Product Philosophy

## Graph Engineering

Buddy treats recurring work as an engineered Graph rather than an improvised multi-Agent conversation.

```text
Engineer definitions once
        ↓
Validate and version them
        ↓
Run the fixed Graph many times
        ↓
Observe state and inspect artifacts
```

The deterministic Scheduler owns control flow. An LLM never decides whether the Graph itself has succeeded, which Node is authorized to run, or whether an approval may be bypassed.

## Agent, Node, and Attempt

```text
Agent   = reusable expertise, model, prompt, Skills, maximum Tools
Node    = one use of an Agent inside a Graph, with a concrete task
Attempt = one isolated execution of that Node
```

A Graph references global Agent IDs. It does not duplicate complete Agent definitions inside every Workflow.

## Artifact-first communication

Agents do not privately chat with each other and do not share writable workspaces. An upstream Node submits immutable files plus a Manifest; the Scheduler materializes those artifacts as downstream input.

This makes handoffs inspectable, hashable, replayable, and suitable for human approval.

## Probabilistic work, deterministic control

The Agent may reason, call Tools, create files, and revise its approach. The Runtime remains strict at the boundary:

- a clean process exit is not success;
- a prose claim is not success;
- only a validated `graph_submit` request can complete a Node;
- only the Scheduler can commit state and unlock dependencies.

## Project-aware definitions, global personal runtime

Buddy reads Graphs, Agents, Skills, and Tools from the nearest project `.buddy` first, then falls back to the global Buddy home (`BUDDY_HOME` or `~/.buddy`). Project mutations are the default when that scope exists; `--global` explicitly selects global authoring. Runtime state, workspaces, results, model configuration, and authentication always remain global.

Different terminal processes can run different Workflows—or repeat the same Workflow—independently.

## File definitions, database runtime

- Definition files are the source of truth for Graphs, Agents, Skills, and Tools.
- SQLite is the source of truth for Runs, Nodes, Attempts, artifacts, approvals, and events.
- Every Run freezes resolved definitions and inputs into a Snapshot.
- Database indexes may be rebuilt from files, but files and database are never competing editable definition sources.

## One embedded Agent runtime

Buddy embeds the Pi SDK. It does not require a local `pi` command and does not automatically inherit `~/.pi`.

Every Agent receives:

```text
Pi SDK default coding prompt
+ Agent SYSTEM.md
+ Buddy execution protocol
+ explicit Skills and Tools from the frozen project/global resolution
+ Node task and frozen inputs
```

This is intentionally one composition model, not a hierarchy of local, bundled, and custom runtimes.

## Two user interfaces, one core

- Humans select a Workflow and observe one Run through the TUI.
- Scripts and coding agents author definitions and inspect Runs through commands and JSON.

The TUI does not contain a chat-based Workflow builder. A coding agent creates JSON and Markdown files, validates them with `buddy ... help` and `buddy ... validate`, and installs them through the CLI.

## Scope discipline

Buddy starts with a local DAG runtime. Arbitrary cycles, distributed Workers, visual Graph editors, and autonomous Supervisor Agents are deferred until real Workflows prove they are necessary.
