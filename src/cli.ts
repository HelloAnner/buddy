#!/usr/bin/env bun

import { chmod, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { buddyHome } from "./paths.ts";
import { BuddyDb } from "./db.ts";
import { DefinitionStore, readDefinition, writeSchemas, type DefinitionKind } from "./definitions.ts";
import { Scheduler, type RunInput } from "./scheduler.ts";
import { collectInputs, selectWorkflow, showRun } from "./tui.ts";

const VERSION = "0.1.0";
const args = process.argv.slice(2);
const home = buddyHome();

async function initHome() {
  await Promise.all(["definitions/graphs", "definitions/agents", "definitions/skills", "definitions/tools", "runtime/runs", "runtime/pi", "logs"]
    .map((path) => mkdir(join(home, path), { recursive: true })));
  await writeFile(join(home, "config.json"), "{}\n", { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  await writeSchemas(join(home, "schemas"));
}
function option(name: string): string | undefined {
  const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined;
}
function repeated(name: string): string[] {
  return args.flatMap((arg, index) => arg === name && args[index + 1] ? [args[index + 1]!] : []);
}
function pairs(values: string[], kind: RunInput["kind"]): Record<string, RunInput> {
  return Object.fromEntries(values.map((entry) => {
    const index = entry.indexOf("=");
    if (index < 1) throw new Error(`Expected name=value: ${entry}`);
    return [entry.slice(0, index), { kind, value: entry.slice(index + 1) }];
  }));
}

async function definitions(kind: DefinitionKind, action?: string) {
  const store = new DefinitionStore(home);
  const noun = kind === "graph" ? "workflow" : "agent";
  if (!action || action === "help") {
    console.log(kind === "graph" ? workflowHelp : agentHelp); return;
  }
  switch (action) {
    case "list":
      for (const id of await store.list(kind)) console.log(id);
      return;
    case "validate": {
      const file = args[2]; if (!file) throw new Error(`Usage: buddy ${noun} validate <file>`);
      const value = await readDefinition(kind as never, file); console.log(`Valid ${kind}: ${(value as { id: string }).id}`); return;
    }
    case "create":
    case "update": {
      const file = option("--file"); if (!file) throw new Error(`Usage: buddy ${noun} ${action} --file <file>`);
      const id = await store.install(kind, file, action === "update"); console.log(`${action === "create" ? "Created" : "Updated"} ${kind}: ${id}`); return;
    }
    case "delete": {
      const id = args[2]; if (!id) throw new Error(`Usage: buddy ${noun} delete <id>`);
      await store.remove(kind, id); console.log(`Deleted ${kind}: ${id}`); return;
    }
    case "export": {
      const id = args[2]; if (!id) throw new Error(`Usage: buddy ${noun} export <id> [--output path]`);
      console.log(await store.export(kind, id, option("--output"))); return;
    }
    default: throw new Error(`Unknown ${noun} command: ${action ?? ""}`);
  }
}

async function run(graphArg?: string) {
  await initHome(); const db = await BuddyDb.open(home); const store = new DefinitionStore(home);
  try {
    const graphId = graphArg ?? (process.stdin.isTTY ? await selectWorkflow(store) : undefined);
    if (!graphId) return;
    const graph = await store.load("graph", graphId);
    const preset = { ...pairs(repeated("--value"), "string"), ...pairs(repeated("--file"), "file") };
    const inputs = args.includes("--no-ui") ? preset : await collectInputs(graph, preset);
    if (!inputs) return;
    const scheduler = new Scheduler(home, db, args.includes("--no-ui")
      ? (event) => { if (event.type !== "node.activity") console.log(`${event.type}${event.nodeId ? ` ${event.nodeId}` : ""}`); } : undefined);
    const runId = await scheduler.createRun(graphId, inputs);
    if (args.includes("--no-ui")) {
      console.log(`Run ${runId}`); await scheduler.execute(runId);
    } else await showRun(db, runId, graph, () => scheduler.execute(runId));
  } finally { db.close(); }
}

async function main() {
  await initHome();
  switch (args[0]) {
    case undefined: return run();
    case "init": console.log(`Initialized ${home}`); return;
    case "home": console.log(home); return;
    case "version": console.log(`buddy ${VERSION}`); return;
    case "workflow": return definitions("graph", args[1]);
    case "agent": return definitions("agent", args[1]);
    case "run": return run(args[1]);
    case "attach": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy attach <run-id>");
      const db = await BuddyDb.open(home); const runRow = db.getRun(id); if (!runRow) { db.close(); throw new Error(`Unknown run: ${id}`); }
      const graph = JSON.parse(await readFile(join(home, "runtime", "runs", id, "snapshot", "graph", "graph.json"), "utf8"));
      await showRun(db, id, graph, async () => {}); db.close(); return;
    }
    case "cancel": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy cancel <run-id>");
      const db = await BuddyDb.open(home); if (!db.getRun(id)) { db.close(); throw new Error(`Unknown run: ${id}`); }
      db.db.transaction(() => {
        db.db.query("update runs set status='CANCELED' where id=? and status in ('PENDING','RUNNING')").run(id);
        db.db.query("update nodes set status='CANCELED' where run_id=? and status='PENDING'").run(id);
      })(); db.event(id, "run.cancel_requested"); db.close(); console.log(`Canceled ${id}`); return;
    }
    case "status": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy status <run-id> [--json]");
      const db = await BuddyDb.open(home); const data = { run: db.getRun(id), nodes: db.listNodes(id) }; db.close();
      if (!data.run) throw new Error(`Unknown run: ${id}`);
      console.log(args.includes("--json") ? JSON.stringify(data, null, 2) : `${data.run.status} ${data.run.graph_id}\n${data.nodes.map((n) => `${n.status.padEnd(10)} ${n.node_id}`).join("\n")}`); return;
    }
    case "logs": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy logs <run-id>");
      const db = await BuddyDb.open(home); for (const event of db.listEvents(id)) console.log(JSON.stringify(event)); db.close(); return;
    }
    case "auth": {
      if (args[1] !== "import-pi") throw new Error("Usage: buddy auth import-pi [--from ~/.pi/agent]");
      const from = option("--from") ?? join(homedir(), ".pi", "agent");
      const target = join(home, "runtime", "pi"); await mkdir(target, { recursive: true });
      await cp(join(from, "auth.json"), join(target, "auth.json"), { force: true });
      await chmod(join(target, "auth.json"), 0o600);
      if (await Bun.file(join(from, "models.json")).exists()) await cp(join(from, "models.json"), join(target, "models.json"), { force: true });
      console.log(`Imported Pi credentials from ${from}`); return;
    }
    case "schema": console.log(join(home, "schemas")); return;
    case "help":
      if (args.includes("--json")) console.log(JSON.stringify(commandReference, null, 2));
      else if (args[1] === "workflow") console.log(workflowHelp);
      else if (args[1] === "agent") console.log(agentHelp);
      else if (args[1] === "run") console.log(runHelp);
      else if (args[1] === "ai" || args[1] === "all") console.log(aiHelp);
      else console.log(help);
      return;
    case "--help": case "-h": console.log(help); return;
    default: throw new Error(`Unknown command: ${args[0]}\n\n${help}`);
  }
}
const help = `buddy ${VERSION} — deterministic Agent workflows\n\nUsage:\n  buddy                              Select and run a workflow in the TUI\n  buddy run <workflow> [options]     Start one workflow\n  buddy workflow <command>           Manage workflow definitions\n  buddy agent <command>              Manage reusable agents\n  buddy status <run-id> [--json]     Inspect a Run\n  buddy logs <run-id>                Print the event stream\n  buddy attach <run-id>              Open a Run Center\n  buddy cancel <run-id>              Cancel a Run\n  buddy auth import-pi               Import local Pi credentials\n  buddy init | home | schema | version\n\nHelp for humans and coding agents:\n  buddy help ai                      Complete authoring and lifecycle guide\n  buddy help workflow               Workflow JSON rules and example\n  buddy help agent                  Agent JSON rules and example\n  buddy help run                    Run options and automation\n  buddy help --json                  Machine-readable command reference`;

const workflowHelp = `Create a Buddy workflow\n\n1. Create a directory containing graph.json and optional prompt files.\n2. Run: buddy workflow validate ./graph.json\n3. Run: buddy workflow create --file ./graph.json\n\nExample graph.json:\n{
  "id": "develop-and-review",
  "name": "Develop and Review",
  "version": "1.0.0",
  "inputs": { "task": { "type": "string", "required": true } },
  "nodes": {
    "develop": { "agent": "developer", "prompt": "./prompts/develop.md", "timeoutSeconds": 900 },
    "review": { "agent": "reviewer", "prompt": "./prompts/review.md", "dependsOn": ["develop"] }
  }
}\n\nRules:\n- id uses lowercase letters, numbers, and hyphens.\n- nodes must form a DAG; arbitrary cycles are rejected.\n- agent references an installed global Agent ID.\n- prompt paths are relative to graph.json and are copied on install.\n- Node tools may only narrow its Agent's tool allowlist.\n- Inputs are string or file and are frozen when the Run starts.\n- Outputs are dynamic; Agents finish with graph_submit.\n- Use buddy schema to locate machine-readable JSON Schemas.`;

const agentHelp = `Create a Buddy agent\n\n1. Create a directory containing agent.json and optional SYSTEM.md.\n2. Run: buddy agent validate ./agent.json\n3. Run: buddy agent create --file ./agent.json\n\nExample agent.json:\n{
  "id": "developer",
  "name": "Developer",
  "version": "1.0.0",
  "model": "openai-codex/gpt-5.4-mini",
  "thinkingLevel": "medium",
  "systemPrompt": "./SYSTEM.md",
  "tools": ["read", "grep", "find", "ls", "write", "edit", "bash"]
}\n\nRules:\n- Agent definitions are global and reusable across workflows.\n- model is default or provider/model.\n- systemPrompt is relative to agent.json and copied on install.\n- tools define maximum permissions; a Graph Node cannot add more.\n- skills reference <BUDDY_HOME>/definitions/skills/<id>/SKILL.md.\n- graph_submit is injected by Buddy automatically.`;

const runHelp = `Run a workflow\n\nInteractive:\n  buddy                         Select a workflow, fill inputs, open Run Center\n  buddy run <workflow>          Skip workflow selection\n  buddy attach <run-id>         Reopen a Run Center\n\nAutomation:\n  buddy run <workflow> --no-ui --value name=value --file name=/path\n  buddy status <run-id> --json\n  buddy logs <run-id>\n  buddy cancel <run-id>\n\nOptions:\n- --value name=value supplies a string input; repeat for multiple values.\n- --file name=/path imports and freezes a file input; repeat as needed.\n- --no-ui rejects missing required inputs instead of prompting.\n- A successful command exits 0; validation or Run failure exits non-zero.`;

const commandReference = {
  version: VERSION,
  home: "~/.buddy (override with BUDDY_HOME)",
  commands: [
    { command: "buddy", purpose: "Select and run a workflow in TUI" },
    { command: "buddy init", purpose: "Initialize global storage and schemas" },
    { command: "buddy agent help", purpose: "Show Agent authoring rules" },
    { command: "buddy agent list|validate|create|update|export|delete", purpose: "Manage Agent definitions" },
    { command: "buddy workflow help", purpose: "Show Workflow authoring rules" },
    { command: "buddy workflow list|validate|create|update|export|delete", purpose: "Manage Workflow definitions" },
    { command: "buddy run <id> [--value k=v] [--file k=p] [--no-ui]", purpose: "Create and execute a Run" },
    { command: "buddy status <run-id> --json", purpose: "Read structured Run and Node state" },
    { command: "buddy logs <run-id>", purpose: "Read append-only events" },
    { command: "buddy attach <run-id>", purpose: "Open Run Center" },
    { command: "buddy cancel <run-id>", purpose: "Request cancellation" },
    { command: "buddy schema", purpose: "Print JSON Schema directory" },
    { command: "buddy auth import-pi", purpose: "Explicitly import existing local Pi credentials" },
  ],
  authoringOrder: ["Create/install Agents", "Create/validate/install Workflow", "Run Workflow", "Inspect status and artifacts"],
};

const aiHelp = `Buddy guide for coding agents\n\nBuddy is file-defined. Do not edit ~/.buddy/runtime or state.db directly. Use CLI commands for definitions and Runs.\n\nRecommended lifecycle:\n1. Inspect: buddy help --json\n2. Inspect schemas: buddy schema\n3. Author and install every referenced Agent.\n4. Author graph.json and prompt files.\n5. Validate before create/update.\n6. Run with --no-ui and explicit inputs.\n7. Parse the Run ID from stdout, then use status --json and logs.\n\n${agentHelp}\n\n${workflowHelp}\n\n${runHelp}`;

main().catch((error) => { console.error(`buddy: ${error instanceof Error ? error.message : error}`); process.exitCode = 1; });
