# Buddy Documentation

- [Product Philosophy](product-philosophy.md) — Graph Engineering, deterministic control, global definitions, and UI boundaries.
- [Agent Runtime and Prompt Composition](agent-runtime.md) — Pi SDK inheritance, resource isolation, Skills, models, and authentication.
- [Tool System](tools.md) — built-in and installable TypeScript Tools, loading, Snapshots, and security.
- [Skills](skills.md) — Agent Skills packages, commands, progressive loading, and snapshots.
- [TUI Interaction](tui.md) — full-screen lifecycle, Run Center, views, keys, ownership, and verification.
- [CLI Run Observation](cli-observability.md) — trigger, find, inspect, follow, verify, conclude, and approve Runs.
- [Workflow Authoring](workflow-authoring.md) — schema, safety, dependency doctor, dry-run, fixture tests, outputs, and deliverables.
- [Implementation Status](implementation-status.md) — implemented, partial, and deferred behavior.
- [Graph Engineering Design](graph-engineering-design.md) — full product decisions, storage, scheduler, artifacts, and TUI.
- [CLI and Authoring Guide](../README.md#cli-as-an-authoring-api) — commands intended for humans and coding agents.

Machine-readable help is also available from the installed CLI:

```bash
buddy help ai
buddy help --json
buddy schema
```
