# Agent Runtime and Prompt Composition

## Decision

Buddy has one Agent runtime model:

> Every Node runs in an isolated Worker using Buddy's embedded Pi SDK. Buddy preserves the Pi SDK's version-matched default coding prompt, then appends the installed Agent's `SYSTEM.md` and Buddy's node-submission protocol.

There is no `local-pi`, `buddy-pi`, profile, or fallback hierarchy. Users install Buddy; they do not need to install the `pi` command.

## Goals

- Preserve the mature Pi coding harness behavior without depending on a local Pi installation.
- Give every Agent a reusable role, model, Tool allowlist, and Skill set.
- Keep runtime state, models, and credentials in the global Buddy home while allowing reviewable project definitions under `.buddy`.
- Ensure Graph execution does not change when a user's unrelated `~/.pi` configuration changes.
- Keep the runtime small enough to understand and reproduce.

## Runtime composition

```text
Buddy Scheduler
    ↓ versioned Worker job
Bundled Worker Process
    ↓
Pi SDK AgentSession
    ├── Pi SDK default system prompt
    ├── Agent SYSTEM.md
    ├── Buddy execution/submission protocol
    ├── Agent Skills from the frozen project/global resolution
    ├── explicit active Tools
    └── Node task and frozen inputs
```

The Scheduler remains authoritative. The Agent can request completion through `graph_submit`, but cannot mark its own Node successful.

## System prompt order

Buddy uses the `base` value supplied by Pi SDK's `DefaultResourceLoader` instead of copying a prompt from a locally installed Pi version:

```ts
systemPromptOverride: (base) => `${base}

${agentSystemPrompt}

${buddyExecutionProtocol}`
```

The effective instruction layers are:

1. **Pi SDK default prompt** — coding-assistant identity, active Tool descriptions and guidelines, Pi harness guidance, and Worker cwd.
2. **Agent `SYSTEM.md`** — durable role, domain standards, working method, and output quality requirements.
3. **Buddy protocol** — Attempt boundaries, input/output locations, and mandatory `graph_submit` completion.
4. **Node prompt** — the concrete task for this Node, sent as the Run's user message rather than permanent Agent identity.
5. **Frozen input artifacts** — materialized under the Attempt's read-only input area.

Using the SDK-provided base matters: Tool-specific prompt sections remain aligned with the active Tool set, and upgrading the Pi SDK upgrades Buddy's base prompt without maintaining a copied fork.

## Agent versus Node

An Agent defines reusable expertise:

```json
{
  "id": "reviewer",
  "name": "Solution Reviewer",
  "version": "1.0.0",
  "model": "openai-codex/gpt-5.6-sol",
  "thinkingLevel": "medium",
  "systemPrompt": "./SYSTEM.md",
  "tools": ["read", "write"],
  "skills": ["solution-review"]
}
```

A Graph Node supplies the task and may narrow permissions:

```json
{
  "review": {
    "agent": "reviewer",
    "prompt": "./prompts/review.md",
    "dependsOn": ["develop"],
    "tools": ["read"]
  }
}
```

```text
Agent = who performs the work
Node  = what that Agent must do in this Workflow
```

## Resource ownership

Buddy never implicitly discovers resources from `~/.pi`.

| Resource | Buddy source |
|---|---|
| Graphs | nearest project `.buddy/definitions/graphs/`, then global fallback |
| Agents | nearest project `.buddy/definitions/agents/`, then global fallback |
| Skills | nearest project `.buddy/definitions/skills/`, then global fallback |
| Tools | Buddy built-ins plus project-first/global-fallback Buddy Tools |
| Auth | `~/.buddy/runtime/pi/auth.json` or provider environment variables |
| Models | Pi SDK catalog plus `~/.buddy/runtime/pi/models.json` |
| Sessions/logs | Current Run's Attempt directory |
| Runtime state | `~/.buddy/runtime/state.db` |

Buddy does not load a user's Pi `AGENTS.md`, Skills, Extensions, prompt templates, Settings, or project `.pi` directories. The Worker cwd is an isolated Attempt workspace, not the directory from which the user launched Buddy.

`buddy auth import-pi` is an explicit one-time migration convenience. It copies credentials into Buddy storage; it does not create a runtime dependency on `~/.pi`.

## Tools

- Agent `tools` defines the maximum Tool allowlist.
- A Node may use the same list or narrow it.
- A Node cannot add a Tool its Agent does not own.
- Buddy injects `graph_submit` independently of the Agent allowlist.
- Tool definitions determine the matching Tool descriptions and guidelines in Pi's generated base prompt.

A business-oriented Agent can usually inherit the short Pi coding base safely while narrowing Tools to read-only capabilities and supplying a strong domain `SYSTEM.md`. If measured behavior later shows unacceptable coding bias, that should be addressed by evidence before adding another runtime mode.

## Skills

Skills are explicitly named by Agent definitions and resolved from Buddy storage. Buddy passes only those Skills to the Worker ResourceLoader. The Pi SDK exposes their descriptions through its normal progressive-disclosure mechanism; the Agent reads the full `SKILL.md` when needed.

Relative references inside a Skill resolve from that Skill's own directory.

## Models and authentication

Agent models use `provider/model` identifiers. Pi SDK's `ModelRuntime` resolves models and credentials from Buddy-owned paths and normal provider environment variables.

A clean machine therefore needs:

1. Buddy installed.
2. Provider credentials configured for Buddy or exported as environment variables.
3. No separately installed Pi CLI.

## Isolation and reproducibility

At Run creation Buddy freezes the Graph, Agent definitions, prompts, and referenced Skills into the Run Snapshot. Each Attempt receives its own cwd, input, workspace, outbox, outputs, logs, and session directories.

The snapshot records the Pi SDK dependency through Buddy's installed version. A Run never depends on whichever Pi CLI version happens to be installed elsewhere on the machine.

## Completion protocol

An Agent response or clean Worker exit is not success. The Agent must:

1. Write deliverables under the Attempt outbox.
2. Call `graph_submit` with a status, summary, and logical output names.
3. Allow Buddy to validate paths, files, hashes, and manifests.
4. Wait for the Scheduler to atomically commit Node state and unlock downstream Nodes.

This separates probabilistic Agent work from deterministic Graph control.

## Non-goals

The initial runtime intentionally does not provide:

- automatic inheritance from a local Pi installation;
- multiple prompt profiles or runtime modes;
- arbitrary Extension discovery;
- per-project `.pi` discovery;
- a second Buddy-maintained copy of Pi's default system prompt.

Add one of these only after a concrete Workflow demonstrates that explicit Buddy Agents, Tools, and Skills cannot express the requirement.
