# Workflow Authoring

Buddy Workflows are validated packages: `graph.json` plus prompt files referenced with package-confined `./...` paths.

## Lifecycle

```bash
buddy workflow validate ./graph.json
buddy workflow doctor ./graph.json
buddy workflow dry-run ./graph.json
buddy workflow test ./graph.json --fixture ./fixture.json
buddy workflow create --file ./graph.json
buddy workflow inspect <id>
buddy workflow show <id>
buddy workflow export <id> --output ./exported
buddy workflow diff <id> --file ./graph.json
buddy workflow update <id> --file ./graph.json
buddy workflow history <id>
buddy workflow rollback <id> <revision>
buddy workflow delete <id>
```

Install referenced Skills, Tools, and Agents before Workflow creation. `create` and `update` refuse unresolved dependencies or Tool permission escalation.

## Definition

```json
{
  "id": "develop-and-review",
  "name": "Develop and Review",
  "description": "Produce and independently review a solution.",
  "version": "1.0.0",
  "tags": ["development", "review"],
  "inputs": {
    "task": { "type": "string", "required": true, "pattern": ".+" },
    "attempts": { "type": "integer", "default": 2, "minimum": 1, "maximum": 5 },
    "strict": { "type": "boolean", "default": true },
    "mode": { "type": "enum", "values": ["fast", "safe"], "default": "safe" },
    "policy": { "type": "file", "extensions": [".md"], "maxBytes": 1048576 },
    "options": { "type": "json", "default": {} }
  },
  "nodes": {
    "develop": {
      "agent": "developer",
      "agentVersion": "1.0.0",
      "prompt": "./prompts/develop.md",
      "outputs": {
        "solution": { "required": true, "mediaType": "text/markdown", "maxBytes": 100000 }
      },
      "retry": { "maxAttempts": 2 },
      "timeoutSeconds": 900
    },
    "review": {
      "agent": "reviewer",
      "prompt": "./prompts/review.md",
      "dependsOn": ["develop"],
      "outputs": { "review": { "required": true, "mediaType": "text/markdown" } },
      "requireDecision": true
    },
    "approve-review": {
      "type": "approval",
      "title": "Confirm the review before publishing",
      "dependsOn": ["review"]
    }
  },
  "deliverables": ["develop/solution", "review/review"],
  "approval": { "required": true, "title": "Approve reviewed solution" }
}
```

For independent investigation followed by adjudication, give both investigators the same dependency and make the reviewer depend on both. The Scheduler runs the investigators in parallel and copies both immutable output directories into the review Attempt.

```text
intake → [runtime-analysis, code-analysis] → report-review → approval → fix
```

## Safety and semantic checks

- Workflow IDs use lowercase letters, numbers, and hyphens.
- Node/Input/Output IDs start with a lowercase letter and contain lowercase letters, numbers, `_`, or `-`.
- Prompt paths must begin `./`, stay inside the package, and exist.
- Dependencies must exist, be unique, and form a DAG.
- Retry is limited to 1–20 attempts; timeout to 1–86400 seconds.
- Enum inputs require values; ranges and regular expressions are validated.
- File extensions and maximum byte sizes are checked when a Run is created.
- Unknown Run inputs are rejected and typed values are normalized before freezing.
- Optional `agentVersion` pins the required installed Agent version and is rechecked when every Run starts.
- Doctor resolves models and provider credentials in addition to Agents, Skills, Tools, and permissions.
- Deliverables must reference declared Node outputs.
- Required outputs, output size/media type, undeclared outputs, and required reviewer decisions are checked before Node success.
- `{ "type": "approval" }` creates a durable human gate without an Agent. It may define only `title` and `dependsOn`.
- A Run pauses at every ready approval Node. Approval records actor, comment, time, and gate ID; approval continues execution, while rejection or requested changes terminates the Run.
- Downstream Nodes that need both a report and its approval should depend on both the producing Agent Node and the approval Node.

## Validation commands

`validate` checks the portable package without requiring installed dependencies:

```bash
buddy workflow validate ./graph.json
```

`doctor` additionally resolves installed resources:

```bash
buddy workflow doctor ./graph.json
```

`inspect` and `dry-run` print inputs, deterministic Stages, Agents, outputs, deliverables, approval, and diagnostics without invoking a model:

```bash
buddy workflow inspect develop-and-review
buddy workflow dry-run develop-and-review --json
```

## Fixture test

A fixture validates every Node's expected submission contract without model cost:

```json
{
  "nodes": {
    "develop": { "outputs": { "solution": "solution.md" } },
    "review": { "decision": "approve", "outputs": { "review": "review.md" } }
  }
}
```

```bash
buddy workflow test develop-and-review --fixture ./fixture.json
```

Fixture testing checks Agent Node coverage, required outputs, and required decisions. Approval Nodes need no fixture because their decisions are durable runtime actions. It is a contract test, not a model-quality test.

## Update history and rollback

`diff` prints deterministic property-level changes before installation. Every successful update archives the complete previous package, including prompts, under Buddy's definition history. `history` lists immutable revision names and `rollback` restores one through the same validation and dependency checks used by normal updates.

```bash
buddy workflow history develop-and-review
buddy workflow rollback develop-and-review 1.0.0-2026-08-02T01-02-03.000Z
```
