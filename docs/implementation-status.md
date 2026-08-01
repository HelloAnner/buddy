# Implementation Status

## Implemented

- Global `~/.buddy` home and `BUDDY_HOME` override.
- `make install` global installation under `~/.local`.
- JSON Schema generation for Graph, Agent, and Tool definitions.
- CLI help for humans and coding agents, including machine-readable JSON.
- Graph and Agent validate/create/update/list/export/delete commands.
- Custom Tool manifest, install, Snapshot, and Worker loading pipeline.
- Agent Skill frontmatter validation, CRUD commands, Snapshot, and progressive runtime loading.
- DAG validation, dependency scheduling, parallel ready Nodes, retry, timeout, and cancellation.
- SQLite Run, Node, Attempt, Artifact, and Event state.
- Frozen Run definitions and imported inputs.
- Isolated Attempt directories.
- Embedded Pi SDK Worker with default-prompt inheritance.
- Explicit Agent model, thinking level, Skills, and Tool allowlist.
- Structured `graph_submit`, SHA-256 manifests, and terminal deliverables.
- TUI Workflow selection, input collection, and single-Run status center.
- Command/JSON Run execution and inspection.
- Real two-Agent development/review example and end-to-end execution.

## Partially implemented or intentionally minimal

- TUI shows dependency-aware Node rows and details; complex DAG lane layout is still minimal.
- Events drive latest activity, but complete Pi session transcripts are not persisted.
- Attempt directories isolate normal operation, but there is no OS/container sandbox preventing a malicious `bash` Tool from escaping.
- Cancellation is cooperative through Worker termination and state polling.

## Not implemented

These were discussed as later enterprise or workflow-language work, not completed MVP behavior:

- approval Node and durable human approval commands;
- conditional routing and failure fallback edges;
- compensation/Saga Nodes;
- `foreach`, `repeatUntil`, or arbitrary cycles;
- resource quotas and mutexes;
- distributed Workers;
- RBAC, SSO, multi-tenancy, and secrets manager integration;
- content-addressed artifact deduplication;
- browser/desktop client;
- autonomous Supervisor Agent;
- enforced Tool sandbox and permission policy.

This file is the implementation truth. Conceptual examples in design documents do not imply a feature is shipped unless it appears under **Implemented**.
