# Project-scoped Buddy definitions

Buddy discovers the nearest `.buddy` directory from the startup directory upward. It reads definitions from that project first and falls back to the global home (`BUDDY_HOME` or `~/.buddy`). A project package with the same kind and ID shadows the global package; an invalid project package is an error, not a reason to fall back.

```sh
buddy init --project
buddy context --json
buddy workflow list --json
```

Merged reads apply to workflows, agents, skills, tools, doctor, the TUI, and run creation. In a project, authoring writes default to the project; pass `--global` to create, update, delete, history, or rollback global definitions explicitly. Runtime state, database, logs, model settings, and authentication always remain in the global home.

## Version control

Commit reviewed, non-secret content under:

- `.buddy/config.json` (currently reserved and empty)
- `.buddy/definitions/graphs`, `agents`, `skills`, and `tools`
- `.buddy/.gitignore`

Tool packages are executable code and require review. Never commit `.buddy/runtime`, `.buddy/logs`, `.buddy/schemas`, definition `.history` archives, database files, `auth.json`, `models.json`, `.env*`, tokens, keys, credentials, or generated run/attempt/session data. `buddy init --project` creates a defensive `.buddy/.gitignore` and never copies global definitions or credentials.

Project `.buddy` directories and definition package trees must be real, package-confined directories: symlinks and special files are rejected to prevent global-write aliases and mutable Snapshots.

## Deterministic runs

Run state remains under the global runtime home. At creation Buddy copies each actually resolved package into the run snapshot and writes `snapshot/manifest.json` with resource kind, ID, scope, version, snapshot path, and SHA-256 directory digest. `buddy inspect <run-id> --json` returns this manifest. Existing runs without a manifest remain readable and report `snapshot: null`.
