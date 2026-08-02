# Implementation Status

## Implemented

- Project scope discovery with project-first/global-fallback definitions; global `~/.buddy` home and `BUDDY_HOME` override remain the exclusive runtime/auth location.
- Scoped authoring (`--global` for explicit global writes), source-aware JSON output, and frozen Snapshot provenance manifests.
- `make install` global installation under `~/.local`.
- JSON Schema generation for Graph, Agent, and Tool definitions.
- CLI help for humans and coding agents, including machine-readable JSON.
- Graph and Agent validate/create/update/list/show/export/delete commands.
- Workflow doctor/inspect/dry-run and model-free submission fixture tests.
- Complete package history on update and validated Workflow rollback.
- Strict Node/Input/Output IDs and package-confined prompt path validation.
- Install-time Agent, Skill, Tool, Tool-permission, model, and provider-credential dependency checks.
- Optional Agent version pins rechecked at Run creation, plus property-level definition diff.
- Typed string/file/number/integer/boolean/enum/JSON inputs with defaults and constraints.
- Required output contracts, media type/size enforcement, decision requirements, and explicit deliverables.
- Custom Tool manifest, install, Snapshot, and Worker loading pipeline.
- Agent Skill frontmatter validation, CRUD commands, Snapshot, and progressive runtime loading.
- DAG validation, dependency scheduling, parallel ready Nodes, retry, timeout, truthful cancellation, and interrupted-Run resume from frozen Snapshots.
- SQLite Run, Node, Attempt, Artifact, and Event state.
- Frozen Run definitions and imported inputs.
- Isolated Attempt directories.
- Embedded Pi SDK Worker with default-prompt inheritance.
- Explicit Agent model, thinking level, Skills, and Tool allowlist.
- Structured `graph_submit`, SHA-256 manifests, and terminal deliverables.
- One-lifecycle, alternate-screen full-screen TUI.
- Searchable Workflow selection and consolidated, validated Run input form.
- Responsive topological Stage/Node view with live details and progress.
- Original Run inputs, automatic final conclusions, reviewer recommendation/findings, and output summary.
- Node model, Attempt/activity/output details, full Tool arguments/results, Run evidence log, Artifact list, and text preview.
- Structured `graph_submit` decision and evidence-backed findings.
- Durable explicit approval Nodes and optional final Workflow approval with `WAITING_APPROVAL`, multiple sequential gates, automatic continuation, approve/reject/request-changes TUI and CLI actions, actor, time, comment, gate ID, and audit events.
- Safe owner cancellation confirmation and attach/quit behavior.
- Event-driven updates plus low-frequency polling for approval-resumed and attached Runs.
- Keyboard help and ANSI-width-safe responsive rendering.
- Command/NDJSON Run execution; Workflow/status Run discovery; comprehensive inspection and final results.
- Separate followable lifecycle logs and filtered NDJSON evidence with Node filters, Tool calls/results, Agent text, submissions, retries, and errors.
- Artifact listing, text display, export, and SHA-256 verification.
- Real two-Agent development/review example and end-to-end execution.

## Partially implemented or intentionally minimal

- TUI groups Nodes by topological Stage; decorative multi-lane ASCII edges are intentionally still minimal.
- Events persist observable Agent text and complete Tool calls/results, but hidden model chain-of-thought is intentionally not exposed; token usage and cost aggregation are not yet displayed.
- Attempt directories isolate normal operation, but there is no OS/container sandbox preventing a malicious `bash` Tool from escaping.
- Cancellation is cooperative through Worker termination and state polling.

## Not implemented

These were discussed as later enterprise or workflow-language work, not completed MVP behavior:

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
