# CLI Run Observation

Every TUI capability has a command/JSON counterpart for shell automation and coding agents.

## Trigger a Workflow

```bash
buddy run <workflow> --no-ui --json \
  --value task="..." \
  --file requirements=/path/requirements.md
```

The command prints the Run ID, streams lifecycle events, waits for DAG execution to finish, and exits non-zero on execution failure. With `--json`, every line is an independent JSON event. A configured approval gate returns after reaching `WAITING_APPROVAL`; approval is a separate durable command.

## Find Runs

```bash
buddy runs
buddy runs <workflow>
buddy runs <workflow> --status RUNNING
buddy runs <workflow> --status WAITING_APPROVAL --json
```

Rows include status, Run ID, Workflow, and creation time.

## Inspect a Run

```bash
buddy inspect <run-id>
buddy inspect <run-id> --json
buddy status <run-id> --json
```

Inspection includes frozen original inputs, every Node's status/model/error/summary/reviewer decision, generated files, and human approval.

## Final Result

```bash
buddy result <run-id>
buddy result <run-id> --json
```

Result includes the original request, terminal or failed Node conclusions, structured reviewer recommendation, errors, artifacts, and human decision.

## Follow Logs and Evidence

```bash
buddy logs <run-id> --follow
buddy evidence <run-id> --node review
buddy evidence <run-id> --node review --json
```

`logs` contains the complete lifecycle stream. `evidence` filters it to Tool calls/results, observable Agent messages, model/Worker events, structured submissions, and approval decisions. `--json` is newline-delimited JSON suitable for streaming consumers.

Buddy does not claim to expose a provider's hidden token-by-token chain-of-thought. Auditability comes from frozen prompts and inputs, observable Agent messages, Tool evidence, summaries, findings, artifacts, and human decisions.

## Generated Files

```bash
buddy artifacts <run-id>
buddy artifacts <run-id> --node review --json
buddy artifact <run-id> review/review
buddy artifact <run-id> review/review --output ./review.md
buddy verify <run-id>
buddy verify <run-id> --json
```

`artifact` prints text files or exports any file. `verify` recalculates SHA-256 for every committed Artifact and exits non-zero on mismatch.

## Resume an Interrupted Run

```bash
buddy resume <run-id> --json
```

Resume uses the frozen Run Snapshot and inputs. An Attempt left `RUNNING` by interruption is recorded as failed, and its Node continues at the next allowed Attempt. Terminal Runs cannot be resumed.

## Human Decision

```bash
buddy approve <run-id> --comment "Evidence reviewed"
buddy reject <run-id> --comment "Security defect remains"
buddy request-changes <run-id> --comment "Add expired-token tests"
```

A decision is accepted only while the Run is `WAITING_APPROVAL`. Buddy records decision, local actor, comment, timestamp, and an append-only audit event.
