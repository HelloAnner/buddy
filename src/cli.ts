#!/usr/bin/env bun

import { createHash } from "node:crypto";
import { chmod, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { buddyContext } from "./paths.ts";
import { BuddyDb } from "./db.ts";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { DefinitionStore, isAgentNode, isApprovalNode, readDefinition, writeSchemas, type DefinitionKind, type GraphDefinition, type GraphDiagnostic } from "./definitions.ts";
import { Scheduler, validateSnapshotManifest, type RunInput } from "./scheduler.ts";
import { readSkill, SkillStore } from "./skills.ts";
import { runTui } from "./tui.ts";

const VERSION = "0.1.0";
const args = process.argv.slice(2);
const context = await buddyContext();
const home = context.globalHome;
const definitionStore = (forceGlobal = false) => new DefinitionStore(home, context.projectHome, forceGlobal ? home : undefined);
const skillStore = (forceGlobal = false) => new SkillStore(home, context.projectHome, forceGlobal ? home : undefined);

async function initProject() {
  const projectHome = join(context.cwd, ".buddy");
  await Promise.all(["graphs", "agents", "skills", "tools"].map((kind) => mkdir(join(projectHome, "definitions", kind), { recursive: true })));
  const create = (file: string, content: string) => writeFile(file, content, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  await create(join(projectHome, "config.json"), "{}\n");
  await create(join(projectHome, ".gitignore"), "runtime/\nlogs/\nschemas/\ndefinitions/**/.history/\nstate.db*\nauth.json\nmodels.json\n.env*\n*.token\n*.key\n");
  return projectHome;
}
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
const activeRun = (status?: string) => status === "PENDING" || status === "RUNNING";
const evidenceEvent = (type: string) => type.startsWith("tool.") || type.startsWith("agent.") || type.startsWith("model.") || type.startsWith("worker.") || type.startsWith("gate.") || type === "node.submitted" || ["run.approved", "run.rejected", "run.changes_requested"].includes(type);
async function runInspection(db: BuddyDb, id: string) {
  const run = db.getRun(id); if (!run) throw new Error(`Unknown run: ${id}`);
  const runDir = join(home, "runtime", "runs", id);
  const inputs = JSON.parse(await readFile(join(runDir, "inputs.json"), "utf8"));
  let snapshot: unknown = null;
  try { snapshot = validateSnapshotManifest(JSON.parse(await readFile(join(runDir, "snapshot", "manifest.json"), "utf8"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return { run, inputs, nodes: db.listNodes(id), approval: db.getApproval(id), approvalGates: db.listApprovalGates(id), artifacts: db.listArtifacts(id), snapshot };
}
function printEvent(event: { sequence: number; created_at: string; node_id: string | null; type: string; data: string }, json: boolean) {
  if (json) return console.log(JSON.stringify({ ...event, data: JSON.parse(event.data) }));
  const data = JSON.parse(event.data) as Record<string, unknown>; const detail = data.activity ?? data.tool ?? data.summary ?? data.error ?? data.text ?? "";
  console.log(`${String(event.sequence).padStart(5)} ${event.created_at} ${event.node_id ?? "-"} ${event.type}${detail ? ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (["tool.started", "tool.finished", "node.submitted", "agent.message"].includes(event.type)) console.log(JSON.stringify(data, null, 2));
}

function graphStages(graph: GraphDefinition) {
  const left = new Set(Object.keys(graph.nodes)), done = new Set<string>(), stages: string[][] = [];
  while (left.size) { const stage = [...left].filter((id) => (graph.nodes[id].dependsOn ?? []).every((dep) => done.has(dep))); if (!stage.length) throw new Error("Graph contains a cycle"); stages.push(stage); for (const id of stage) { left.delete(id); done.add(id); } }
  return stages;
}
async function graphTarget(store: DefinitionStore, target: string) { return await Bun.file(target).exists() ? readDefinition("graph", target) : store.load("graph", target); }
async function runtimeDiagnostics(store: DefinitionStore, graph: GraphDefinition): Promise<GraphDiagnostic[]> {
  const diagnostics: GraphDiagnostic[] = []; let auth: Record<string, unknown> = {};
  try { auth = JSON.parse(await readFile(join(home, "runtime", "pi", "auth.json"), "utf8")); } catch {}
  const runtime = await ModelRuntime.create({ authPath: join(home, "runtime", "pi", "auth.json"), modelsPath: join(home, "runtime", "pi", "models.json") });
  for (const agentId of new Set(Object.values(graph.nodes).filter(isAgentNode).map((node) => node.agent))) {
    let agent; try { agent = await store.load("agent", agentId); } catch { continue; } const configured = agent.model ?? "default"; if (configured === "default") continue;
    const slash = configured.indexOf("/"); const provider = configured.slice(0, slash), model = configured.slice(slash + 1);
    diagnostics.push(runtime.getModel(provider, model) ? { level: "ok", resource: `agent:${agentId}`, message: `Model ${configured} is available` } : { level: "error", resource: `agent:${agentId}`, message: `Unknown model: ${configured}` });
    diagnostics.push(auth[provider] ? { level: "ok", resource: `agent:${agentId}`, message: `Credentials for ${provider} are configured` } : { level: "error", resource: `agent:${agentId}`, message: `Missing credentials for ${provider}` });
  }
  return diagnostics;
}
function flatten(value: unknown, path = "", result: Record<string, unknown> = {}) {
  if (value && typeof value === "object" && !Array.isArray(value)) for (const [key, child] of Object.entries(value)) flatten(child, path ? `${path}.${key}` : key, result);
  else result[path] = value; return result;
}

async function definitions(kind: DefinitionKind, action?: string) {
  const store = definitionStore(args.includes("--global"));
  const noun = kind === "graph" ? "workflow" : kind;
  if (!action || action === "help") {
    console.log(kind === "graph" ? workflowHelp : kind === "agent" ? agentHelp : toolHelp); return;
  }
  switch (action) {
    case "list": {
      const items = await store.listResolved(kind);
      if (args.includes("--json")) console.log(JSON.stringify(items.map(({ definition: _definition, ...item }) => ({ ...item, packagePath: item.packageRoot })), null, 2));
      else for (const item of items) console.log(item.id);
      return;
    }
    case "validate": {
      const file = args[2]; if (!file) throw new Error(`Usage: buddy ${noun} validate <file>`);
      const value = await readDefinition(kind as never, file); console.log(`Valid ${kind}: ${(value as { id: string }).id}`); return;
    }
    case "show": {
      const id = args[2]; if (!id) throw new Error(`Usage: buddy ${noun} show <id>`); console.log(JSON.stringify(await store.load(kind as never, id), null, 2)); return;
    }
    case "doctor": case "inspect": case "dry-run": case "test": {
      if (kind !== "graph") throw new Error(`${action} is only available for workflows`); const target = args[2]; if (!target) throw new Error(`Usage: buddy workflow ${action} <id|graph.json>`);
      const graph = await graphTarget(store, target); const diagnostics = [...await store.diagnoseGraph(graph), ...await runtimeDiagnostics(store, graph)]; const errors = diagnostics.filter((item) => item.level === "error"); const stages = graphStages(graph);
      if (action === "test") {
        if (errors.length) throw new Error(`Workflow doctor failed:\n${errors.map((item) => `- ${item.message}`).join("\n")}`);
        const fixtureFile = option("--fixture"); if (!fixtureFile) throw new Error("Usage: buddy workflow test <id|graph.json> --fixture <fixture.json>");
        const fixture = JSON.parse(await readFile(fixtureFile, "utf8")) as { nodes?: Record<string, { decision?: string; outputs?: Record<string, unknown> }> };
        for (const [nodeId, node] of Object.entries(graph.nodes)) {
          if (isApprovalNode(node)) continue;
          const result = fixture.nodes?.[nodeId]; if (!result) throw new Error(`Fixture missing node: ${nodeId}`);
          for (const [name, spec] of Object.entries(node.outputs ?? {})) if (spec.required && !result.outputs?.[name]) throw new Error(`Fixture ${nodeId} missing output: ${name}`);
          if (node.requireDecision && !["approve", "changes_required", "reject"].includes(result.decision ?? "")) throw new Error(`Fixture ${nodeId} requires a valid decision`);
        }
        console.log(`Workflow fixture passed: ${graph.id}`); return;
      }
      const graphResolution = await Bun.file(target).exists() ? { scope: "external", file: target } : (() => store.resolve("graph", target))();
      const resolvedGraph = await graphResolution;
      const resolution = "definition" in resolvedGraph ? { graph: { scope: resolvedGraph.scope, file: resolvedGraph.file, packagePath: resolvedGraph.packageRoot }, dependencies: diagnostics.filter((item) => item.scope).map((item) => ({ resource: item.resource, scope: item.scope, message: item.message })) } : { graph: resolvedGraph, dependencies: diagnostics.filter((item) => item.scope) };
      const report = { graph: { id: graph.id, name: graph.name, version: graph.version, description: graph.description, tags: graph.tags }, resolution, inputs: graph.inputs ?? {}, stages: stages.map((nodes, index) => ({ stage: index + 1, nodes: nodes.map((id) => ({ id, ...graph.nodes[id] })) })), deliverables: graph.deliverables ?? [], approval: graph.approval, diagnostics };
      if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`${graph.name ?? graph.id} · ${graph.version}${graph.description ? `\n${graph.description}` : ""}\n\nInputs\n${Object.entries(graph.inputs ?? {}).map(([name, spec]) => `  ${name}  ${spec.type}${spec.required ? "  required" : spec.default !== undefined ? `  default=${JSON.stringify(spec.default)}` : ""}`).join("\n") || "  None"}\n\nExecution plan`);
        for (const [index, nodes] of stages.entries()) { console.log(`  Stage ${index + 1}`); for (const id of nodes) { const node = graph.nodes[id]; console.log(`    ${id} → ${isApprovalNode(node) ? `human approval (${node.title ?? id})` : node.agent}${node.outputs ? ` → ${Object.keys(node.outputs).join(",")}` : ""}`); } }
        console.log(`\nDeliverables\n${graph.deliverables?.map((item) => `  ${item}`).join("\n") ?? "  Terminal Node outputs"}\n\nApproval\n  ${graph.approval?.required ? graph.approval.title ?? "Required" : "Not required"}\n\nDiagnostics`);
        for (const item of diagnostics) console.log(`  ${item.level === "ok" ? "✓" : "×"} ${item.resource}: ${item.message}`);
      }
      if (errors.length) process.exitCode = 1; return;
    }
    case "create":
    case "update": {
      const file = option("--file"); if (!file) throw new Error(`Usage: buddy ${noun} ${action}${action === "update" ? " <id>" : ""} --file <file>`);
      const value = await readDefinition(kind as never, file) as { id: string };
      if (kind === "graph") {
        const errors = [...await store.diagnoseGraph(value as GraphDefinition), ...await runtimeDiagnostics(store, value as GraphDefinition)].filter((item) => item.level === "error");
        if (errors.length) throw new Error(`Workflow doctor failed:\n${errors.map((item) => `- ${item.resource}: ${item.message}`).join("\n")}`);
      }
      if (action === "update" && args[2] && !args[2].startsWith("--") && args[2] !== value.id) throw new Error(`Update ID ${args[2]} does not match definition ID ${value.id}`);
      const id = await store.install(kind, file, action === "update"); console.log(`${action === "create" ? "Created" : "Updated"} ${kind}: ${id}`); return;
    }
    case "diff": {
      const id = args[2], file = option("--file"); if (!id || !file) throw new Error(`Usage: buddy ${noun} diff <id> --file <file>`);
      const before = flatten(await store.load(kind as never, id)), after = flatten(await readDefinition(kind as never, file)); const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
      const changes = keys.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
      if (!changes.length) console.log("No changes"); else for (const key of changes) { console.log(`- ${key}: ${JSON.stringify(before[key])}`); console.log(`+ ${key}: ${JSON.stringify(after[key])}`); } return;
    }
    case "history": {
      const id = args[2]; if (!id) throw new Error(`Usage: buddy ${noun} history <id>`); for (const revision of await store.history(kind, id)) console.log(revision); return;
    }
    case "rollback": {
      const id = args[2], revision = args[3]; if (!id || !revision) throw new Error(`Usage: buddy ${noun} rollback <id> <revision>`);
      await store.rollback(kind, id, revision); console.log(`Rolled back ${kind}: ${id} → ${revision}`); return;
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

async function skills(action?: string) {
  const store = skillStore(args.includes("--global"));
  if (!action || action === "help") { console.log(skillHelp); return; }
  switch (action) {
    case "list": { const items = await store.listResolved(); if (args.includes("--json")) console.log(JSON.stringify(items.map(({ baseDir: _base, ...item }) => item), null, 2)); else for (const item of items) console.log(item.id); return; }
    case "show": { const id = args[2]; if (!id) throw new Error("Usage: buddy skill show <id> [--json]"); const item = await store.resolve(id); const content = await readFile(item.file, "utf8"); console.log(args.includes("--json") ? JSON.stringify({ ...item, content }, null, 2) : content); return; }
    case "validate": {
      const file = args[2]; if (!file) throw new Error("Usage: buddy skill validate <SKILL.md>");
      console.log(`Valid skill: ${(await readSkill(file)).name}`); return;
    }
    case "create": case "update": {
      const file = option("--file"); if (!file) throw new Error(`Usage: buddy skill ${action} --file <SKILL.md>`);
      const id = await store.install(file, action === "update"); console.log(`${action === "create" ? "Created" : "Updated"} skill: ${id}`); return;
    }
    case "delete": { const id = args[2]; if (!id) throw new Error("Usage: buddy skill delete <id>"); await store.remove(id); console.log(`Deleted skill: ${id}`); return; }
    case "export": { const id = args[2]; if (!id) throw new Error("Usage: buddy skill export <id>"); console.log(await store.export(id, option("--output"))); return; }
    default: throw new Error(`Unknown skill command: ${action}`);
  }
}

async function run(graphArg?: string) {
  await initHome(); const db = await BuddyDb.open(home); const store = definitionStore();
  const preset = { ...pairs(repeated("--value"), "string"), ...pairs(repeated("--file"), "file") };
  try {
    if (args.includes("--no-ui")) {
      if (!graphArg) throw new Error("--no-ui requires a workflow ID");
      const json = args.includes("--json");
      const scheduler = new Scheduler(home, db, (event) => { if (event.type !== "node.activity") console.log(json ? JSON.stringify(event) : `${event.type}${event.nodeId ? ` ${event.nodeId}` : ""}`); }, store);
      const runId = await scheduler.createRun(graphArg, preset); console.log(json ? JSON.stringify({ type: "run.accepted", runId }) : `Run ${runId}`); await scheduler.execute(runId); return;
    }
    await runTui(db, store, {
      start: async (graphId, inputs, onEvent) => {
        const scheduler = new Scheduler(home, db, onEvent, store); const runId = await scheduler.createRun(graphId, inputs);
        return { runId, execution: scheduler.execute(runId) };
      },
      cancel: async (runId) => db.cancel(runId),
      decide: async (runId, decision) => {
        if (db.pendingApprovalGates(runId).length) {
          db.decideGate(runId, decision, process.env.USER ?? "local-user");
          if (db.getRun(runId)?.status === "PENDING") void new Scheduler(home, db).execute(runId, true).catch(() => {});
        } else db.decide(runId, decision, process.env.USER ?? "local-user");
      },
    }, { graphId: graphArg, preset });
  } finally { db.close(); }
}

async function main() {
  await initHome();
  switch (args[0]) {
    case undefined: return run();
    case "init": { const initialized = args.includes("--project") ? await initProject() : home; console.log(`Initialized ${initialized}`); return; }
    case "context": console.log(args.includes("--json") ? JSON.stringify(context, null, 2) : `Definitions: ${context.activeDefinitionHome}\nRuntime: ${context.runtimeHome}`); return;
    case "home": console.log(args.includes("--json") ? JSON.stringify(context, null, 2) : context.globalHome); return;
    case "version": console.log(`buddy ${VERSION}`); return;
    case "workflow": return definitions("graph", args[1]);
    case "agent": return definitions("agent", args[1]);
    case "tool": return definitions("tool", args[1]);
    case "skill": return skills(args[1]);
    case "run": return run(args[1]);
    case "attach": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy attach <run-id>");
      const db = await BuddyDb.open(home); const runRow = db.getRun(id); if (!runRow) { db.close(); throw new Error(`Unknown run: ${id}`); }
      const graph = JSON.parse(await readFile(join(home, "runtime", "runs", id, "snapshot", "graph", "graph.json"), "utf8"));
      const store = definitionStore();
      await runTui(db, store, {
        start: async () => { throw new Error("Attach cannot start a Run"); }, cancel: async () => {},
        decide: async (runId, decision) => {
          if (db.pendingApprovalGates(runId).length) {
            db.decideGate(runId, decision, process.env.USER ?? "local-user");
            if (db.getRun(runId)?.status === "PENDING") void new Scheduler(home, db).execute(runId, true).catch(() => {});
          } else db.decide(runId, decision, process.env.USER ?? "local-user");
        },
      }, { attachRunId: id, attachGraph: graph });
      db.close(); return;
    }
    case "cancel": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy cancel <run-id>");
      const db = await BuddyDb.open(home); db.cancel(id); db.close(); console.log(`Canceled ${id}`); return;
    }
    case "resume": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy resume <run-id> [--json]");
      const db = await BuddyDb.open(home); const json = args.includes("--json");
      try {
        const scheduler = new Scheduler(home, db, (event) => { if (event.type !== "node.activity") console.log(json ? JSON.stringify(event) : `${event.type}${event.nodeId ? ` ${event.nodeId}` : ""}`); });
        await scheduler.execute(id, true);
      } finally { db.close(); }
      return;
    }
    case "approve": case "reject": case "request-changes": {
      const id = args[1]; if (!id) throw new Error(`Usage: buddy ${args[0]} <run-id> [--gate <node-id>] [--comment <text>] [--json]`);
      const decision = args[0] === "approve" ? "APPROVED" : args[0] === "reject" ? "REJECTED" : "CHANGES_REQUESTED";
      const db = await BuddyDb.open(home); const gates = db.pendingApprovalGates(id), json = args.includes("--json");
      try {
        if (gates.length) {
          const gate = db.decideGate(id, decision, process.env.USER ?? "local-user", option("--comment"), option("--gate"));
          console.log(json ? JSON.stringify({ type: `gate.${decision.toLowerCase()}`, runId: id, nodeId: gate.node_id }) : `${decision.replaceAll("_", " ")}: ${id}/${gate.node_id}`);
          if (decision === "APPROVED" && db.getRun(id)?.status === "PENDING") {
            const scheduler = new Scheduler(home, db, (event) => { if (event.type !== "node.activity") console.log(json ? JSON.stringify(event) : `${event.type}${event.nodeId ? ` ${event.nodeId}` : ""}`); });
            await scheduler.execute(id, true);
          }
        } else {
          db.decide(id, decision, process.env.USER ?? "local-user", option("--comment"));
          console.log(json ? JSON.stringify({ type: `run.${decision.toLowerCase()}`, runId: id }) : `${decision.replaceAll("_", " ")}: ${id}`);
        }
      } finally { db.close(); }
      return;
    }
    case "runs": {
      const graphId = args[1]?.startsWith("-") ? undefined : args[1]; const db = await BuddyDb.open(home);
      const rows = db.listRuns(graphId, option("--status")); db.close();
      console.log(args.includes("--json") ? JSON.stringify(rows, null, 2) : rows.map((row) => `${row.status.padEnd(18)} ${row.id}  ${row.graph_id}  ${row.created_at}`).join("\n")); return;
    }
    case "status": case "inspect": {
      const id = args[1]; if (!id) throw new Error(`Usage: buddy ${args[0]} <run-id> [--json]`);
      const db = await BuddyDb.open(home); const data = await runInspection(db, id); db.close();
      if (args.includes("--json")) console.log(JSON.stringify(data, null, 2));
      else {
        console.log(`${data.run.status} ${data.run.graph_id} ${data.run.id}${data.run.error ? `\nError: ${data.run.error}` : ""}\n\nInputs\n${Object.entries(data.inputs).map(([name, input]) => `  ${name}: ${JSON.stringify(input)}`).join("\n")}\n\nNodes`);
        for (const node of data.nodes) console.log(`  ${node.status.padEnd(10)} ${node.node_id}  ${node.model ?? "default"}${node.decision ? `  ${node.decision}` : ""}\n    ${node.summary ?? node.error ?? node.activity ?? "Waiting"}`);
        console.log(`\nArtifacts\n${data.artifacts.map((artifact) => `  ${artifact.node_id}/${artifact.name}  ${artifact.size} B  ${artifact.id}`).join("\n") || "  None"}`);
        if (data.approvalGates.length) console.log(`\nApproval gates\n${data.approvalGates.map((gate) => `  ${gate.node_id}  ${gate.status}${gate.actor ? ` by ${gate.actor}` : ""}${gate.comment ? ` — ${gate.comment}` : ""}`).join("\n")}`);
        if (data.approval) console.log(`\nFinal human decision\n  ${data.approval.decision} by ${data.approval.actor}${data.approval.comment ? ` — ${data.approval.comment}` : ""}`);
      } return;
    }
    case "result": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy result <run-id> [--json]"); const db = await BuddyDb.open(home); const data = await runInspection(db, id);
      const graph = JSON.parse(await readFile(join(home, "runtime", "runs", id, "snapshot", "graph", "graph.json"), "utf8"));
      const dependedOn = new Set(Object.values(graph.nodes as Record<string, { dependsOn?: string[] }>).flatMap((node) => node.dependsOn ?? []));
      const result = { run: data.run, inputs: data.inputs, conclusions: data.nodes.filter((node) => !dependedOn.has(node.node_id) || node.status === "FAILED").map((node) => ({ nodeId: node.node_id, model: node.model, status: node.status, decision: node.decision, summary: node.summary, error: node.error })), approvalGates: data.approvalGates, approval: data.approval, artifacts: data.artifacts };
      db.close(); console.log(args.includes("--json") ? JSON.stringify(result, null, 2) : `${result.run.status} ${result.run.graph_id}${result.run.error ? `\nError: ${result.run.error}` : ""}\n\nOriginal request\n${Object.entries(result.inputs).map(([name, input]) => `  ${name}: ${JSON.stringify(input)}`).join("\n")}\n\nFinal conclusions\n${result.conclusions.map((item) => `  ${item.nodeId} [${item.decision ?? item.status}] ${item.summary ?? item.error ?? "No summary"}`).join("\n")}\n\nArtifacts\n${result.artifacts.map((artifact) => `  ${artifact.node_id}/${artifact.name} (${artifact.size} B)`).join("\n")}${result.approval ? `\n\nHuman decision\n  ${result.approval.decision} by ${result.approval.actor}` : ""}`); return;
    }
    case "logs": case "evidence": {
      const id = args[1]; if (!id) throw new Error(`Usage: buddy ${args[0]} <run-id> [--follow] [--node <id>] [--json]`);
      const db = await BuddyDb.open(home); if (!db.getRun(id)) { db.close(); throw new Error(`Unknown run: ${id}`); }
      const json = args.includes("--json"); const node = option("--node"); let sequence = 0;
      do {
        for (const event of db.listEventsAfter(id, sequence)) { sequence = event.sequence; if ((!node || event.node_id === node) && (args[0] === "logs" || evidenceEvent(event.type))) printEvent(event, json); }
        if (!args.includes("--follow") || !activeRun(db.getRun(id)?.status)) break; await Bun.sleep(500);
      } while (true);
      db.close(); return;
    }
    case "artifacts": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy artifacts <run-id> [--node <id>] [--json]"); const db = await BuddyDb.open(home);
      if (!db.getRun(id)) { db.close(); throw new Error(`Unknown run: ${id}`); } const rows = db.listArtifacts(id, option("--node")); db.close();
      console.log(args.includes("--json") ? JSON.stringify(rows, null, 2) : rows.map((row) => `${row.node_id}/${row.name}  ${row.media_type ?? "file"}  ${row.size} B  ${row.sha256}\n  ${row.id}`).join("\n")); return;
    }
    case "artifact": {
      const id = args[1], selector = args[2]; if (!id || !selector) throw new Error("Usage: buddy artifact <run-id> <artifact-id|node/name> [--output <file>]"); const db = await BuddyDb.open(home);
      const artifact = db.getArtifact(selector) ?? db.listArtifacts(id).find((row) => `${row.node_id}/${row.name}` === selector || row.name === selector); db.close();
      if (!artifact || artifact.run_id !== id) throw new Error(`Unknown artifact: ${selector}`); const output = option("--output");
      if (output) { await cp(artifact.path, output); console.log(output); }
      else if (artifact.media_type?.startsWith("text/") || ["application/json", "application/xml"].includes(artifact.media_type ?? "")) process.stdout.write(await readFile(artifact.path));
      else console.log(`${artifact.path}\n${artifact.media_type ?? "binary"} · ${artifact.size} B · sha256:${artifact.sha256}`); return;
    }
    case "verify": {
      const id = args[1]; if (!id) throw new Error("Usage: buddy verify <run-id> [--json]"); const db = await BuddyDb.open(home);
      if (!db.getRun(id)) { db.close(); throw new Error(`Unknown run: ${id}`); } const results = await Promise.all(db.listArtifacts(id).map(async (artifact) => ({ artifact: `${artifact.node_id}/${artifact.name}`, ok: createHash("sha256").update(await readFile(artifact.path)).digest("hex") === artifact.sha256 }))); db.close();
      console.log(args.includes("--json") ? JSON.stringify(results, null, 2) : results.map((item) => `${item.ok ? "OK" : "FAILED"} ${item.artifact}`).join("\n")); if (results.some((item) => !item.ok)) process.exitCode = 1; return;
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
      else if (args[1] === "tool") console.log(toolHelp);
      else if (args[1] === "skill") console.log(skillHelp);
      else if (args[1] === "run") console.log(runHelp);
      else if (args[1] === "ai" || args[1] === "all") console.log(aiHelp);
      else console.log(help);
      return;
    case "--help": case "-h": console.log(help); return;
    default: throw new Error(`Unknown command: ${args[0]}\n\n${help}`);
  }
}
const help = `buddy ${VERSION} — deterministic Agent workflows\n\nUsage:\n  buddy                              Select and run a workflow in the TUI\n  buddy run <workflow> [options]     Start one workflow\n  buddy workflow <command>           Manage workflow definitions\n  buddy agent <command>              Manage reusable agents\n  buddy tool <command>               Manage executable Tools\n  buddy skill <command>              Manage instructional Skills\n  buddy runs [workflow]              List Run IDs by Workflow/status
  buddy inspect <run-id>             Inputs, Nodes, errors, files, approval
  buddy result <run-id>              Original request and final conclusions
  buddy logs <run-id> [--follow]     Follow execution events
  buddy evidence <run-id>            Tool calls/results and Agent messages
  buddy artifacts <run-id>           List generated files and hashes
  buddy artifact <run-id> <name>     Print or export a generated file
  buddy verify <run-id>              Verify generated file checksums
  buddy status <run-id> [--json]     Structured Run state
  buddy attach <run-id>              Open a Run Center\n  buddy cancel <run-id>              Cancel an active Run\n  buddy resume <run-id>              Resume an interrupted Run\n  buddy approve <run-id>             Approve a Gate and continue\n  buddy reject <run-id>              Reject a waiting Run\n  buddy request-changes <run-id>     Request changes on a waiting Run\n  buddy auth import-pi               Import local Pi credentials\n  buddy init [--project] | context [--json] | home [--json] | schema | version\n    home prints the backward-compatible global runtime/auth home; context labels active definitions.\n\nHelp for humans and coding agents:\n  buddy help ai                      Complete authoring and lifecycle guide\n  buddy help workflow               Workflow JSON rules and example\n  buddy help agent                  Agent JSON rules and example\n  buddy help tool                   Tool package rules and example\n  buddy help skill                  Skill package rules\n  buddy help run                    Run options and automation\n  buddy help --json                  Machine-readable command reference`;

const workflowHelp = `Create a Buddy workflow

Authoring commands:
  buddy workflow validate ./graph.json
  buddy workflow doctor ./graph.json
  buddy workflow inspect <id|graph.json> [--json]
  buddy workflow dry-run <id|graph.json> [--json]
  buddy workflow test <id|graph.json> --fixture <fixture.json>
  buddy workflow create --file ./graph.json [--global]
  buddy workflow update <id> --file ./graph.json [--global]
  buddy workflow show|export|delete <id>
  buddy workflow diff <id> --file ./graph.json
  buddy workflow history <id>
  buddy workflow rollback <id> <revision>
  buddy workflow list

Graph capabilities:
- Deterministic DAG dependencies, retry, timeout, and Tool narrowing.
- string, file, number, integer, boolean, enum, and JSON inputs with defaults and constraints.
- Required output contracts, media type/size checks, reviewer decision requirements, and explicit deliverables.
- Explicit durable human approval Nodes between Agent stages, plus optional final approval.
- Strict IDs and package-confined ./ prompt paths.

Validation levels:
- validate checks JSON Schema, DAG, paths, inputs, outputs, and deliverables.
- doctor also checks installed Agents, Skills, Tools, and Tool permissions.
- create/update run all dependency checks and refuse broken Workflows.
- dry-run prints deterministic Stages without invoking a model.
- test validates mock Node submissions from a fixture without model cost.

Reads resolve the nearest project .buddy first and then global definitions. Mutations default to the project when present; pass --global to write global definitions. Runtime and credentials always remain global. Install dependencies before creating a Workflow. Use buddy schema for the machine-readable contract.`;

const agentHelp = `Create a Buddy agent\n\n1. Create a directory containing agent.json and optional SYSTEM.md.\n2. Run: buddy agent validate ./agent.json\n3. Run: buddy agent create --file ./agent.json [--global]\n\nExample agent.json:\n{
  "id": "developer",
  "name": "Developer",
  "version": "1.0.0",
  "model": "openai-codex/gpt-5.4-mini",
  "thinkingLevel": "medium",
  "systemPrompt": "./SYSTEM.md",
  "tools": ["read", "grep", "find", "ls", "write", "edit", "bash"]
}\n\nRules:\n- Agent definitions are resolved from the nearest project .buddy first, then the global home.\n- Mutations default to the project when present; pass --global to modify global definitions.\n- Every Agent inherits the bundled Pi SDK default prompt; systemPrompt is appended after it.\n- Buddy does not automatically load ~/.pi; definitions come from project/global Buddy homes while runtime credentials stay global.\n- model is default or provider/model.\n- systemPrompt is relative to agent.json and copied on install.\n- tools define maximum permissions; a Graph Node cannot add more.\n- skills resolve project-first with global fallback.\n- graph_submit is injected by Buddy automatically.`;

const skillHelp = `Create a Buddy Skill\n\nA Skill follows the Agent Skills standard:\n  my-skill/SKILL.md\n  my-skill/scripts/\n  my-skill/references/\n\nSKILL.md starts with YAML frontmatter:\n---\nname: my-skill\ndescription: What it does and when the Agent should use it.\n---\n\n# Instructions\n...\n\nCommands:\n  buddy skill validate ./my-skill/SKILL.md\n  buddy skill create --file ./my-skill/SKILL.md [--global]\n  buddy skill update --file ./my-skill/SKILL.md [--global]\n  buddy skill list|show|export|delete\n\nSkills resolve project-first with global fallback. Mutations default to the project when present; pass --global for global storage. The selected package is frozen into the global Run Snapshot; runtime and credentials never enter the project.`;

const toolHelp = `Create a Buddy Tool\n\nA custom Tool is an executable TypeScript package:\n  my_tool/tool.json\n  my_tool/index.ts\n\ntool.json:\n{
  "id": "business_query",
  "name": "Business Query",
  "version": "1.0.0",
  "entry": "./index.ts",
  "description": "Query business records",
  "permissions": ["network"]
}\n\nindex.ts:\nexport default ({ defineTool, Type }) => defineTool({
  name: "business_query",
  label: "Business Query",
  description: "Query business records",
  parameters: Type.Object({ query: Type.String() }),
  async execute(_id, params) {
    return { content: [{ type: "text", text: params.query }], details: {} };
  }
});\n\nInstall:\n  buddy tool validate ./my_tool/tool.json\n  buddy tool create --file ./my_tool/tool.json [--global]\n\nRules:\n- The manifest ID and exported Tool name must match.\n- The entry must remain inside the Tool package.\n- The entry default-exports a factory receiving Buddy-provided defineTool and Type.\n- Tool code executes with Worker permissions; install only trusted code.\n- Only Tools explicitly referenced by the active Agent/Node are loaded.\n- Tools resolve project-first with global fallback; mutations default to the project and --global selects global storage.\n- Runtime/auth remain global, and the selected package is frozen into the global Run Snapshot.`;

const runHelp = `Run a workflow\n\nInteractive:\n  buddy                         Select a workflow, fill inputs, open Run Center\n  buddy run <workflow>          Skip workflow selection\n  buddy attach <run-id>         Reopen a Run Center\n\nAutomation:\n  buddy run <workflow> --no-ui --json --value name=value --file name=/path\n  buddy resume <run-id> --json
  buddy runs <workflow> --status RUNNING --json
  buddy inspect <run-id> --json
  buddy result <run-id> --json
  buddy logs <run-id> --follow
  buddy evidence <run-id> [--node <id>] --json
  buddy artifacts <run-id> [--node <id>] --json
  buddy artifact <run-id> <node/name> [--output <file>]
  buddy verify <run-id> --json
  buddy cancel <run-id>
  buddy resume <run-id> [--json]
  buddy approve|reject|request-changes <run-id> [--gate <node-id>] [--comment <text>] [--json]\n\nOptions:\n- --value name=value supplies a string input; repeat for multiple values.\n- --file name=/path imports and freezes a file input; repeat as needed.\n- --no-ui rejects missing required inputs instead of prompting.\n- --json makes non-interactive Run events newline-delimited JSON.\n- A successful command exits 0; validation or Run failure exits non-zero.`;

const commandReference = {
  version: VERSION,
  home: "nearest project .buddy definitions, then global ~/.buddy (override global with BUDDY_HOME); runtime/auth always global",
  commands: [
    { command: "buddy", purpose: "Select and run a workflow in TUI" },
    { command: "buddy init", purpose: "Initialize global storage and schemas" },
    { command: "buddy init --project", purpose: "Initialize a safe project definitions tree without runtime or credentials" },
    { command: "buddy context --json", purpose: "Report cwd, project/global homes, runtime home, and definition search order" },
    { command: "buddy agent help", purpose: "Show Agent authoring rules" },
    { command: "buddy agent list|validate|create|update|export|delete [--global]", purpose: "Read project-first/global-fallback Agents or manage the selected write scope" },
    { command: "buddy tool help", purpose: "Show executable Tool package rules" },
    { command: "buddy tool list|validate|create|update|export|delete [--global]", purpose: "Read project-first/global-fallback Tools or manage the selected write scope" },
    { command: "buddy skill help", purpose: "Show Agent Skill package rules" },
    { command: "buddy skill list|show|validate|create|update|export|delete [--global]", purpose: "Read merged or manage scoped Skill packages" },
    { command: "buddy workflow help", purpose: "Show Workflow authoring rules" },
    { command: "buddy workflow list|show|validate|doctor|inspect|dry-run|test|create|update|diff|history|rollback|export|delete [--global]", purpose: "Read project-first/global-fallback definitions or manage the selected write scope" },
    { command: "buddy run <id> [--value k=v] [--file k=p] [--no-ui] [--json]", purpose: "Create and execute a Run" },
    { command: "buddy runs [workflow] [--status status] [--json]", purpose: "Find Run IDs globally or for one Workflow" },
    { command: "buddy inspect <run-id> [--json]", purpose: "Read inputs, Nodes, errors, files, and approval" },
    { command: "buddy result <run-id> [--json]", purpose: "Read original request and final conclusions" },
    { command: "buddy logs|evidence <run-id> [--follow] [--node id] [--json]", purpose: "Read or follow observable execution evidence" },
    { command: "buddy artifacts <run-id> [--node id] [--json]", purpose: "List generated files" },
    { command: "buddy artifact <run-id> <id|node/name> [--output file]", purpose: "Print or export a generated file" },
    { command: "buddy verify <run-id> [--json]", purpose: "Verify artifact SHA-256 checksums" },
    { command: "buddy status <run-id> --json", purpose: "Read structured Run and Node state" },
    { command: "buddy attach <run-id>", purpose: "Open Run Center" },
    { command: "buddy cancel <run-id>", purpose: "Cancel an active Run" },
    { command: "buddy resume <run-id> [--json]", purpose: "Resume an interrupted Run from its frozen Snapshot" },
    { command: "buddy approve|reject|request-changes <run-id> [--gate node-id] [--comment text] [--json]", purpose: "Decide a durable Gate; approval continues execution" },
    { command: "buddy schema", purpose: "Print JSON Schema directory" },
    { command: "buddy auth import-pi", purpose: "Explicitly import existing local Pi credentials" },
  ],
  authoringOrder: ["Create/install custom Tools and Skills", "Create/install Agents", "Create/validate/install Workflow", "Run Workflow", "Inspect status and artifacts"],
};

const aiHelp = `Buddy guide for coding agents\n\nBuddy is file-defined. Do not edit ~/.buddy/runtime or state.db directly. Use CLI commands for definitions and Runs.\n\nRecommended lifecycle:\n1. Inspect: buddy help --json\n2. Inspect schemas: buddy schema\n3. Author and install every custom Tool and Skill.\n4. Author and install every referenced Agent.\n5. Author graph.json and prompt files.\n6. Validate before create/update.\n7. Run with --no-ui and explicit inputs.\n8. Parse the Run ID from stdout, then use status --json and logs.\n\n${toolHelp}\n\n${skillHelp}\n\n${agentHelp}\n\n${workflowHelp}\n\n${runHelp}`;

main().catch((error) => { console.error(`buddy: ${error instanceof Error ? error.message : error}`); process.exitCode = 1; });
