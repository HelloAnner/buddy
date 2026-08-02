import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { BuddyDb, type NodeRow } from "./db.ts";
import { DefinitionStore, isAgentNode, isApprovalNode, type AgentDefinition, type GraphDefinition, type ResolvedDefinition } from "./definitions.ts";
import type { Submission, WorkerJob } from "./worker.ts";
import { SkillStore } from "./skills.ts";
import { assertContained, assertResourceId, assertSafePackage } from "./path-safety.ts";

export interface RunInput { kind: "file" | "string"; value: string }
export type ActivityListener = (event: { type: string; runId: string; nodeId?: string; data?: unknown }) => void;
const PI_BUILTIN_TOOLS = new Set(["read", "write", "edit", "bash", "grep", "find", "ls", "graph_submit"]);
export const mediaTypeMatches = (actual: string | null, expected: string) => actual?.split(";", 1)[0]?.trim().toLowerCase() === expected.split(";", 1)[0]!.trim().toLowerCase();

async function sha256(file: string): Promise<string> {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}
export interface SnapshotManifestResource { kind: "graph" | "agent" | "skill" | "tool"; id: string; scope: "project" | "global"; version?: string; snapshotPath: string; digest: string }
export interface SnapshotManifest { schemaVersion: 1; resources: SnapshotManifestResource[] }
export function validateSnapshotManifest(value: unknown): SnapshotManifest {
  if (!value || typeof value !== "object" || (value as any).schemaVersion !== 1 || !Array.isArray((value as any).resources)) throw new Error("Invalid Snapshot manifest schema");
  for (const resource of (value as any).resources) {
    if (!resource || !["graph", "agent", "skill", "tool"].includes(resource.kind) || !["project", "global"].includes(resource.scope) || typeof resource.id !== "string" || typeof resource.snapshotPath !== "string" || !/^[a-f0-9]{64}$/.test(resource.digest)) throw new Error("Invalid Snapshot manifest resource");
    assertResourceId(resource.id, "Snapshot resource ID");
    if (resource.snapshotPath.startsWith("/") || resource.snapshotPath.split(/[\\/]/).includes("..")) throw new Error("Invalid Snapshot manifest path");
  }
  return value as SnapshotManifest;
}
async function hashDirectory(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (directory: string) => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name); hash.update(relative(root, path));
      if (entry.isDirectory()) await walk(path); else hash.update(await readFile(path));
    }
  };
  await walk(root); return hash.digest("hex");
}

export class Scheduler {
  readonly store: DefinitionStore;
  constructor(readonly home: string, readonly db: BuddyDb, readonly onEvent?: ActivityListener, store?: DefinitionStore) {
    this.store = store ?? new DefinitionStore(home);
  }
  private notify(type: string, runId: string, nodeId?: string, data?: unknown) {
    this.db.event(runId, type, nodeId, data);
    this.onEvent?.({ type, runId, nodeId, data });
  }

  async createRun(graphId: string, supplied: Record<string, RunInput>): Promise<string> {
    assertResourceId(graphId, "graph ID");
    const resolvedGraph = await this.store.resolve("graph", graphId);
    const graph = resolvedGraph.definition;
    const agents = new Map<string, ResolvedDefinition<AgentDefinition>>();
    const tools = new Map<string, ResolvedDefinition>();
    const skillStore = new SkillStore(this.home, this.store.projectHome);
    const skills = new Map<string, Awaited<ReturnType<SkillStore["resolve"]>>>();
    for (const node of Object.values(graph.nodes)) {
      if (!isAgentNode(node)) continue;
      if (!agents.has(node.agent)) agents.set(node.agent, await this.store.resolve("agent", node.agent));
      const agent = agents.get(node.agent)!.definition;
      if (node.agentVersion && node.agentVersion !== agent.version) throw new Error(`Agent ${agent.id} version ${agent.version} does not match required ${node.agentVersion}`);
      if (node.tools?.some((tool) => !(agent.tools ?? []).includes(tool))) throw new Error(`Node requests tools not allowed by agent ${agent.id}`);
      for (const tool of agent.tools ?? []) if (!PI_BUILTIN_TOOLS.has(tool) && !tools.has(tool)) tools.set(tool, await this.store.resolve("tool", tool));
      for (const skill of agent.skills ?? []) if (!skills.has(skill)) skills.set(skill, await skillStore.resolve(skill));
    }
    for (const name of Object.keys(supplied)) if (!graph.inputs?.[name]) throw new Error(`Unknown input: ${name}`);
    for (const [name, spec] of Object.entries(graph.inputs ?? {})) {
      const input = supplied[name];
      if (spec.required && !input) throw new Error(`Missing required input: ${name}`);
      if (input && spec.type === "file" && input.kind !== "file") throw new Error(`Input ${name} must use --file`);
      if (input && spec.type !== "file" && input.kind !== "string") throw new Error(`Input ${name} must use --value`);
    }
    const runId = crypto.randomUUID();
    const runDir = join(this.home, "runtime", "runs", runId);
    const snapshot = join(runDir, "snapshot");
    await mkdir(join(runDir, "inputs"), { recursive: true });
    const resources: Array<{ kind: "graph" | "agent" | "skill" | "tool"; id: string; scope: "project" | "global"; version?: string; source: string; target: string }> = [];
    const add = async (kind: "graph" | "agent" | "skill" | "tool", id: string, scope: "project" | "global", source: string, target: string, version?: string) => {
      assertResourceId(id, `${kind} ID`);
      const destination = join(snapshot, target); assertContained(snapshot, destination, "Snapshot destination"); await assertSafePackage(source);
      await cp(source, destination, { recursive: true }); await assertSafePackage(destination); resources.push({ kind, id, scope, version, source, target });
    };
    await add("graph", graph.id, resolvedGraph.scope, resolvedGraph.packageRoot, "graph", graph.version);
    for (const resolved of agents.values()) await add("agent", resolved.id, resolved.scope, resolved.packageRoot, `agents/${resolved.id}`, resolved.definition.version);
    for (const resolved of skills.values()) await add("skill", resolved.id, resolved.scope, resolved.packageRoot, `skills/${resolved.id}`);
    for (const resolved of tools.values()) await add("tool", resolved.id, resolved.scope, resolved.packageRoot, `tools/${resolved.id}`, (resolved.definition as { version: string }).version);
    const manifest = validateSnapshotManifest({ schemaVersion: 1, resources: await Promise.all(resources.map(async ({ source: _source, target, ...resource }) => ({ ...resource, snapshotPath: target, digest: await hashDirectory(join(snapshot, target)) }))) });
    await writeFile(join(snapshot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const revision = await hashDirectory(snapshot);
    const inputManifest: Record<string, unknown> = {};
    for (const [name, spec] of Object.entries(graph.inputs ?? {})) {
      const input = supplied[name]; if (!input && spec.default === undefined) continue;
      if (spec.type === "file") {
        const source = resolve(input!.value); const info = await stat(source); if (!info.isFile()) throw new Error(`Input ${name} must be a file`);
        if (spec.maxBytes && info.size > spec.maxBytes) throw new Error(`Input ${name} exceeds ${spec.maxBytes} bytes`);
        if (spec.extensions?.length && !spec.extensions.includes(extname(source))) throw new Error(`Input ${name} must use extension: ${spec.extensions.join(", ")}`);
        const target = join(runDir, "inputs", name, basename(source)); await mkdir(dirname(target), { recursive: true }); await cp(source, target);
        inputManifest[name] = { kind: "file", path: relative(runDir, target), size: info.size };
        continue;
      }
      const raw: unknown = input?.value ?? spec.default; let value: unknown = raw;
      if (spec.type === "number" || spec.type === "integer") {
        value = typeof raw === "number" ? raw : Number(raw); if (!Number.isFinite(value) || spec.type === "integer" && !Number.isInteger(value)) throw new Error(`Input ${name} must be ${spec.type}`);
        if (spec.minimum !== undefined && (value as number) < spec.minimum || spec.maximum !== undefined && (value as number) > spec.maximum) throw new Error(`Input ${name} is outside the allowed range`);
      } else if (spec.type === "boolean") {
        if (typeof raw === "boolean") value = raw; else if (raw === "true" || raw === "false") value = raw === "true"; else throw new Error(`Input ${name} must be true or false`);
      } else if (spec.type === "json") { if (typeof raw === "string") try { value = JSON.parse(raw); } catch { throw new Error(`Input ${name} must be valid JSON`); } }
      else value = String(raw);
      if (spec.type === "enum" && !spec.values?.includes(value as string)) throw new Error(`Input ${name} must be one of: ${spec.values?.join(", ")}`);
      if (spec.pattern && !new RegExp(spec.pattern).test(value as string)) throw new Error(`Input ${name} does not match ${spec.pattern}`);
      inputManifest[name] = { kind: spec.type, value };
    }
    await writeFile(join(runDir, "inputs.json"), `${JSON.stringify(inputManifest, null, 2)}\n`);
    const now = new Date().toISOString();
    this.db.db.transaction(() => {
      this.db.db.query("insert into runs values(?,?,?,?,?,?,?,?,?)").run(runId, graph.id, graph.version, revision, "PENDING", now, null, null, null);
      const insert = this.db.db.query("insert into nodes(run_id,node_id,agent_id,status,attempt,model) values(?,?,?,?,0,?)");
      for (const [id, node] of Object.entries(graph.nodes)) insert.run(runId, id, isAgentNode(node) ? node.agent : "human", "PENDING", isAgentNode(node) ? agents.get(node.agent)?.definition.model ?? "default" : "human");
    })();
    this.notify("run.created", runId, undefined, { graphId, snapshot: manifest });
    return runId;
  }

  async execute(runId: string, resume = false): Promise<void> {
    const run = this.db.getRun(runId);
    if (!run) throw new Error(`Unknown run: ${runId}`);
    if (resume) this.db.resume(runId);
    else if (run.status !== "PENDING") throw new Error(`Run cannot be started: ${run.status}`);
    const graph = JSON.parse(await readFile(join(this.home, "runtime", "runs", runId, "snapshot", "graph", "graph.json"), "utf8")) as GraphDefinition;
    this.db.db.query("update runs set status='RUNNING',started_at=coalesce(started_at,?) where id=? and status='PENDING'").run(new Date().toISOString(), runId);
    this.notify(resume ? "run.restarted" : "run.started", runId);
    try {
      const completed = new Set<string>();
      while (completed.size < Object.keys(graph.nodes).length) {
        const status = this.db.getRun(runId)?.status;
        if (status === "CANCELED") throw new Error("Run canceled");
        if (status === "WAITING_APPROVAL") return;
        const rows = this.db.listNodes(runId);
        const failed = rows.find((row) => row.status === "FAILED");
        if (failed) throw new Error(`Node failed: ${failed.node_id}: ${failed.error}`);
        for (const row of rows) if (row.status === "SUCCEEDED") completed.add(row.node_id);
        if (completed.size === Object.keys(graph.nodes).length) break;
        const ready = Object.entries(graph.nodes).filter(([id, node]) => !completed.has(id)
          && rows.find((row) => row.node_id === id)?.status === "PENDING"
          && (node.dependsOn ?? []).every((dependency) => completed.has(dependency)));
        if (!ready.length) throw new Error("No runnable nodes remain");
        const results = await Promise.allSettled(ready.map(([id]) => this.executeNode(runId, graph, id)));
        const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (rejected) throw rejected.reason;
        if (this.db.getRun(runId)?.status === "WAITING_APPROVAL") return;
      }
      if (graph.deliverables?.length) {
        for (const reference of graph.deliverables) {
          const [nodeId, name] = reference.split("/"); const artifact = this.db.listArtifacts(runId, nodeId).find((item) => item.name === name)!;
          await mkdir(join(this.home, "runtime", "runs", runId, "deliverables", nodeId, name), { recursive: true });
          await cp(artifact.path, join(this.home, "runtime", "runs", runId, "deliverables", nodeId, name, basename(artifact.path)));
        }
      } else {
        const dependedOn = new Set(Object.values(graph.nodes).flatMap((node) => node.dependsOn ?? []));
        for (const id of Object.keys(graph.nodes).filter((id) => !dependedOn.has(id) && isAgentNode(graph.nodes[id]))) {
          const row = this.db.listNodes(runId).find((item) => item.node_id === id)!;
          await cp(join(this.home, "runtime", "runs", runId, "nodes", id, "attempts", String(row.attempt), "outputs"), join(this.home, "runtime", "runs", runId, "deliverables", id), { recursive: true });
        }
      }
      if (graph.approval?.required) {
        this.db.db.query("update runs set status='WAITING_APPROVAL' where id=?").run(runId);
        this.notify("run.waiting_approval", runId, undefined, { title: graph.approval.title ?? "Approve workflow result" });
      } else {
        this.db.db.query("update runs set status='SUCCEEDED',finished_at=? where id=?").run(new Date().toISOString(), runId);
        this.notify("run.succeeded", runId);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.db.getRun(runId)?.status === "CANCELED") {
        this.db.db.query("update runs set finished_at=?,error=? where id=?").run(new Date().toISOString(), message, runId);
        this.notify("run.canceled", runId);
      } else {
        this.db.db.query("update runs set status='FAILED',finished_at=?,error=? where id=?").run(new Date().toISOString(), message, runId);
        this.notify("run.failed", runId, undefined, { error: message });
      }
      throw error;
    }
  }

  private async executeNode(runId: string, graph: GraphDefinition, nodeId: string): Promise<void> {
    const node = graph.nodes[nodeId];
    if (isApprovalNode(node)) {
      const title = node.title ?? `Approve ${nodeId}`;
      this.db.waitForApproval(runId, nodeId, title);
      this.notify("run.waiting_approval", runId, nodeId, { gate: nodeId, title });
      return;
    }
    if (!isAgentNode(node)) throw new Error(`Node ${nodeId} has no Agent`);
    const agent = JSON.parse(await readFile(join(this.home, "runtime", "runs", runId, "snapshot", "agents", node.agent, "agent.json"), "utf8")) as AgentDefinition;
    const maxAttempts = (node.retry?.maxAttempts ?? 1) + this.db.listAttempts(runId, nodeId).filter((attempt) => attempt.error === "Interrupted before resume" || attempt.status === "RETRY_REQUESTED").length;
    const previous = this.db.listNodes(runId).find((row) => row.node_id === nodeId)!;
    let lastError = previous.error ?? "Retry limit exhausted";
    for (let attempt = previous.attempt + 1; attempt <= maxAttempts; attempt++) {
      const attemptDir = join(this.home, "runtime", "runs", runId, "nodes", nodeId, "attempts", String(attempt));
      await Promise.all(["input", "workspace", "outbox", "outputs", "logs", "session"].map((name) => mkdir(join(attemptDir, name), { recursive: true })));
      await cp(join(this.home, "runtime", "runs", runId, "inputs"), join(attemptDir, "input", "run"), { recursive: true });
      await cp(join(this.home, "runtime", "runs", runId, "inputs.json"), join(attemptDir, "input", "run.json"));
      for (const dependency of node.dependsOn ?? []) {
        if (!isAgentNode(graph.nodes[dependency])) continue;
        const row = this.db.listNodes(runId).find((item) => item.node_id === dependency)!;
        await cp(join(this.home, "runtime", "runs", runId, "nodes", dependency, "attempts", String(row.attempt), "outputs"), join(attemptDir, "input", dependency), { recursive: true });
      }
      const started = new Date().toISOString();
      this.db.db.query("update nodes set status='RUNNING',attempt=?,started_at=?,error=null where run_id=? and node_id=?").run(attempt, started, runId, nodeId);
      this.db.db.query("insert into attempts values(?,?,?,?,?,?,?)").run(runId, nodeId, attempt, "RUNNING", started, null, null);
      this.notify("node.started", runId, nodeId, { attempt });
      try {
        const result = await this.spawnWorker(runId, nodeId, attemptDir, graph, agent);
        if (!result.ok) throw new Error(result.submission?.summary || "Agent submitted failure");
        await this.commitOutputs(runId, nodeId, attempt, attemptDir, result.submission!, node.outputs, node.requireDecision);
        const finished = new Date().toISOString();
        this.db.db.query("update attempts set status='SUCCEEDED',finished_at=? where run_id=? and node_id=? and number=?").run(finished, runId, nodeId, attempt);
        this.db.db.query("update nodes set status='SUCCEEDED',finished_at=?,activity=?,summary=?,decision=? where run_id=? and node_id=?")
          .run(finished, result.submission?.summary ?? "Completed", result.submission?.summary ?? null, result.submission?.decision ?? null, runId, nodeId);
        this.notify("node.submitted", runId, nodeId, result.submission);
        this.notify("node.succeeded", runId, nodeId, { attempt });
        return;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        const finished = new Date().toISOString();
        if (this.db.getRun(runId)?.status === "CANCELED") {
          this.db.db.query("update attempts set status='CANCELED',finished_at=?,error=? where run_id=? and node_id=? and number=?").run(finished, lastError, runId, nodeId, attempt);
          this.db.db.query("update nodes set status='CANCELED',finished_at=?,error=? where run_id=? and node_id=?").run(finished, lastError, runId, nodeId);
          this.notify("node.canceled", runId, nodeId, { attempt }); return;
        }
        this.db.db.query("update attempts set status='FAILED',finished_at=?,error=? where run_id=? and node_id=? and number=?").run(finished, lastError, runId, nodeId, attempt);
        if (attempt < maxAttempts) this.notify("node.retrying", runId, nodeId, { attempt, error: lastError });
      }
    }
    this.db.db.query("update nodes set status='FAILED',finished_at=?,error=? where run_id=? and node_id=?").run(new Date().toISOString(), lastError, runId, nodeId);
    this.notify("node.failed", runId, nodeId, { error: lastError });
  }

  private async spawnWorker(runId: string, nodeId: string, attemptDir: string, graph: GraphDefinition, agent: AgentDefinition): Promise<{ ok: boolean; submission?: Submission }> {
    const node = graph.nodes[nodeId];
    if (!isAgentNode(node)) throw new Error(`Node ${nodeId} has no Agent`);
    const snapshot = join(this.home, "runtime", "runs", runId, "snapshot");
    const graphDir = join(snapshot, "graph");
    const agentDir = join(snapshot, "agents", agent.id);
    const systemPrompt = agent.systemPrompt ? await readFile(resolve(agentDir, agent.systemPrompt), "utf8") : `You are ${agent.name ?? agent.id}.`;
    const task = node.prompt ? await readFile(resolve(graphDir, node.prompt), "utf8") : `Execute workflow node ${nodeId}.`;
    const skills = (agent.skills ?? []).map((id) => ({ id, file: join(snapshot, "skills", id, "SKILL.md") }));
    const activeTools = node.tools ?? agent.tools ?? [];
    const customTools = activeTools.filter((id) => !PI_BUILTIN_TOOLS.has(id)).map((id) => ({
      id,
      manifest: join(snapshot, "tools", id, "tool.json"),
    }));
    const job: WorkerJob = {
      cwd: join(attemptDir, "workspace"), agentDir: join(this.home, "runtime", "pi"), systemPrompt,
      prompt: `${task}\n\nInputs are in ../input. Write outputs under ../outbox.`,
      tools: activeTools, customTools, skills, model: agent.model, thinkingLevel: agent.thinkingLevel,
    };
    const jobFile = join(attemptDir, "job.json");
    await writeFile(jobFile, JSON.stringify(job));
    const packagedWorker = join(dirname(process.execPath), "buddy-worker.js");
    const worker = await Bun.file(packagedWorker).exists() ? packagedWorker : join(import.meta.dir, "worker-entry.ts");
    const proc = Bun.spawn(["bun", worker, jobFile], { stdout: "pipe", stderr: "pipe", env: process.env });
    const stderr = new Response(proc.stderr).text();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; proc.kill(); }, (node.timeoutSeconds ?? 3600) * 1000);
    const cancellation = setInterval(() => { if (this.db.getRun(runId)?.status === "CANCELED") proc.kill(); }, 250);
    let final: { ok: boolean; submission?: Submission } | undefined, code: number;
    try {
      const reader = proc.stdout.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          if (!line) continue;
          const event = JSON.parse(line) as { type: string; activity?: string; ok?: boolean; submission?: Submission; [key: string]: unknown };
          if (event.type === "activity") {
            this.db.db.query("update nodes set activity=? where run_id=? and node_id=?").run(event.activity ?? null, runId, nodeId);
            this.notify("node.activity", runId, nodeId, { activity: event.activity });
          } else if (event.type === "result") final = { ok: Boolean(event.ok), submission: event.submission };
          else {
            const { type, ...data } = event; this.notify(type, runId, nodeId, data);
          }
        }
      }
      code = await proc.exited;
    } catch (error) {
      proc.kill(); await proc.exited; throw error;
    } finally {
      clearTimeout(timeout); clearInterval(cancellation);
    }
    if (timedOut) throw new Error(`Node timed out after ${node.timeoutSeconds ?? 3600}s`);
    if (this.db.getRun(runId)?.status === "CANCELED") throw new Error("Run canceled");
    if (code !== 0) throw new Error((await stderr).trim() || `Worker exited ${code}`);
    if (!final) throw new Error("Worker returned no result");
    return final;
  }

  private async commitOutputs(
    runId: string, nodeId: string, attempt: number, attemptDir: string, submission: Submission,
    contract?: Record<string, { required?: boolean; mediaType?: string; maxBytes?: number }>, requireDecision?: boolean,
  ): Promise<void> {
    if (requireDecision && !submission.decision) throw new Error(`Node ${nodeId} must submit a decision`);
    for (const [name, spec] of Object.entries(contract ?? {})) if (spec.required && !submission.outputs[name]) throw new Error(`Node ${nodeId} must submit output: ${name}`);
    if (contract) for (const name of Object.keys(submission.outputs)) if (!contract[name]) throw new Error(`Node ${nodeId} submitted undeclared output: ${name}`);
    const outbox = resolve(attemptDir, "outbox");
    const manifest: Array<Record<string, unknown>> = [];
    for (const [name, supplied] of Object.entries(submission.outputs)) {
      const source = resolve(outbox, supplied.replace(/^outbox\//, ""));
      if (source !== outbox && !source.startsWith(`${outbox}/`)) throw new Error(`Output escapes outbox: ${supplied}`);
      const info = await stat(source);
      if (!info.isFile()) throw new Error(`Output is not a file: ${supplied}`);
      const target = join(attemptDir, "outputs", name, basename(source));
      await mkdir(dirname(target), { recursive: true });
      await rename(source, target);
      const digest = await sha256(target);
      const id = `${runId}:${nodeId}:${attempt}:${name}`;
      const createdAt = new Date().toISOString();
      const mediaType = Bun.file(target).type || null; const spec = contract?.[name];
      if (spec?.maxBytes && info.size > spec.maxBytes) throw new Error(`Output ${nodeId}/${name} exceeds ${spec.maxBytes} bytes`);
      if (spec?.mediaType && !mediaTypeMatches(mediaType, spec.mediaType)) throw new Error(`Output ${nodeId}/${name} must be ${spec.mediaType}, got ${mediaType ?? "unknown"}`);
      this.db.db.query("insert into artifacts values(?,?,?,?,?,?,?,?,?,?)").run(id, runId, nodeId, attempt, name, target, mediaType, info.size, digest, createdAt);
      manifest.push({ id, name, path: relative(join(attemptDir, "outputs"), target), producer: { runId, nodeId, attempt }, mediaType, size: info.size, sha256: digest, createdAt });
    }
    await writeFile(join(attemptDir, "outputs", "manifest.json"), `${JSON.stringify({
      summary: submission.summary, decision: submission.decision, findings: submission.findings, artifacts: manifest,
    }, null, 2)}\n`);
  }
}
