# TUI Interaction

Buddy's TUI is a full-screen alternate-screen application. One terminal process owns or observes one Run; it is not a chat transcript and not a global dashboard.

## Lifecycle

```text
Workflow Picker
      ↓
Run Input Form
      ↓
Single Run Center
      ├── Node Details
      ├── Execution Evidence
      ├── Artifacts / Preview
      ├── Automatic Final Result
      ├── Human Approval Confirmation
      ├── Keyboard Help
      └── Cancel Confirmation
```

The terminal and TUI are started once. Screen transitions do not destroy and recreate terminal sessions.

## Workflow Picker

- Displays name, ID, version, and Node count.
- `/` enters incremental search.
- Arrow keys or `j/k` select.
- Enter continues to the Run form.

## Run Input Form

All Graph inputs appear together. CLI `--value` and `--file` arguments prefill fields. The form distinguishes required/optional values, checks required fields and file existence, and blocks Run creation until valid.

```text
↑↓ / j k   select field
enter       edit field
ctrl+r      create Run
esc         return
```

## Run Center

The Run Center groups Nodes into deterministic topological Stages. Wide terminals show Stage/Node state and selected Node details side by side; narrow terminals show the Stage list without forcing an unreadable graph.

```text
Buddy
Custom Tool Demo
RUNNING · <run-id>

Stage 1                         │ transform
> ◉ transform                   │ Status    RUNNING
                                │ Agent     tool-agent
                                │ Attempt   1
                                │ Elapsed   0m 7s
                                │ Activity  text_transform completed

Progress 0/1 · Elapsed 0m 7s
```

Status is communicated by symbols and text, not color alone.

## Views

| Key | View/action |
|---|---|
| `↑↓`, `j/k` | Select or scroll |
| `enter` | Selected Node details |
| `l` | Run event log |
| `o` | Selected Node artifacts |
| `?` | Keyboard help |
| `esc` | Back |
| `q` | Quit an attached/completed Run |
| `ctrl+c` | Open owner-only cancellation confirmation |

Node Details includes status, Agent, model, Attempt, elapsed time, summary, reviewer decision, errors, all Attempts, outputs, and recent activity. Artifact view includes media type, size, hash, and text preview. Execution Evidence provides the append-only timeline and selected event payload, including Tool arguments/results and observable Agent messages.

When execution reaches an explicit approval Node or completes with `approval.required`, Buddy opens the Result screen. It shows the frozen original request, conclusions, reviewer findings, artifacts, approval history, and the pending decision. `a`, `r`, and `c` open confirmation for approve, reject, and request changes. Approving a Node gate automatically resumes the same frozen Run and returns to the Run Center.

## Ownership and safety

The process that starts a Run owns its Worker. While that Run is active, `q` does not silently abandon the Worker; the footer explains that Ctrl+C is required to request cancellation. Ctrl+C opens a `y/n` confirmation.

`buddy attach <run-id>` may quit while observing and cannot cancel through its keybindings. If it approves a Node gate and thereby resumes execution, that TUI becomes the Worker owner and applies the same safe-quit rule as a newly started Run.

## Updates

Runs rerender from Scheduler events and poll SQLite every 750ms so execution resumed after an approval is visible from either an owning or attached TUI. Rendering does not write database state; cancellation and approval go through Application actions.

## Rendering

- Uses the terminal alternate screen and restores the previous screen on exit.
- Fills the available terminal height.
- Switches to a narrow layout below 90 columns.
- Uses ANSI-aware `visibleWidth` padding and truncation.
- Uses Pi TUI's `Input`, key parsing, wrapping, terminal, and render loop.

## Verification

In addition to Bun tests for topological Stages, the full compiled and globally installed CLI has been exercised through a real pseudo-terminal at 120×36 columns:

1. Opened full-screen input form.
2. Started `tool-demo` with Ctrl+R.
3. Observed live `read`, custom `text_transform`, `write`, and `graph_submit` activity.
4. Reached `SUCCEEDED` and exited normally.
5. Attached to the completed Run.
6. Opened Node Attempts, Artifacts, artifact text preview, and Run Events.

The real smoke Run produced `FULL SCREEN TUI` through the custom Tool and completed successfully.
