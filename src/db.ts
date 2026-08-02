import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export type RunStatus = "PENDING" | "RUNNING" | "WAITING_APPROVAL" | "SUCCEEDED" | "REJECTED" | "CHANGES_REQUESTED" | "FAILED" | "CANCELED";
export type NodeStatus = "PENDING" | "RUNNING" | "WAITING_APPROVAL" | "SUCCEEDED" | "FAILED" | "SKIPPED" | "CANCELED";

export interface RunRow {
  id: string;
  graph_id: string;
  graph_version: string;
  revision: string;
  status: RunStatus;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
}
export interface NodeRow {
  run_id: string;
  node_id: string;
  agent_id: string;
  status: NodeStatus;
  attempt: number;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  activity: string | null;
  summary: string | null;
  model: string | null;
  decision: string | null;
}
export type ApprovalDecision = "APPROVED" | "REJECTED" | "CHANGES_REQUESTED";
export interface ApprovalRow { run_id: string; decision: ApprovalDecision; actor: string; comment: string | null; created_at: string }
export interface ApprovalGateRow { run_id: string; node_id: string; title: string; status: "WAITING_APPROVAL" | ApprovalDecision; actor: string | null; comment: string | null; created_at: string; decided_at: string | null }
export interface AttemptRow { run_id: string; node_id: string; number: number; status: string; started_at: string; finished_at: string | null; error: string | null }
export interface ArtifactRow { id: string; run_id: string; node_id: string; attempt: number; name: string; path: string; media_type: string | null; size: number; sha256: string; created_at: string }
export interface EventRow { sequence: number; run_id: string; type: string; node_id: string | null; data: string; created_at: string }

export class BuddyDb {
  private constructor(readonly db: Database) {}

  static async open(home: string): Promise<BuddyDb> {
    const file = join(home, "runtime", "state.db");
    await mkdir(dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    db.exec("pragma journal_mode = WAL; pragma foreign_keys = ON; pragma busy_timeout = 5000;");
    db.exec(`
      create table if not exists runs (
        id text primary key, graph_id text not null, graph_version text not null, revision text not null,
        status text not null, created_at text not null, started_at text, finished_at text, error text
      );
      create table if not exists nodes (
        run_id text not null references runs(id) on delete cascade, node_id text not null, agent_id text not null,
        status text not null, attempt integer not null default 0, started_at text, finished_at text, error text, activity text,
        primary key (run_id, node_id)
      );
      create table if not exists attempts (
        run_id text not null, node_id text not null, number integer not null, status text not null,
        started_at text not null, finished_at text, error text,
        primary key (run_id, node_id, number)
      );
      create table if not exists artifacts (
        id text primary key, run_id text not null, node_id text not null, attempt integer not null,
        name text not null, path text not null, media_type text, size integer not null, sha256 text not null, created_at text not null,
        unique (run_id, node_id, attempt, name)
      );
      create table if not exists events (
        sequence integer primary key autoincrement, run_id text not null, type text not null,
        node_id text, data text not null, created_at text not null
      );
      create table if not exists approvals (
        run_id text primary key references runs(id) on delete cascade, decision text not null,
        actor text not null, comment text, created_at text not null
      );
      create table if not exists approval_gates (
        run_id text not null references runs(id) on delete cascade, node_id text not null, title text not null,
        status text not null, actor text, comment text, created_at text not null, decided_at text,
        primary key (run_id, node_id)
      );
    `);
    const nodeColumns = new Set(db.query<{ name: string }, []>("pragma table_info(nodes)").all().map((column) => column.name));
    if (!nodeColumns.has("summary")) db.exec("alter table nodes add column summary text");
    if (!nodeColumns.has("model")) db.exec("alter table nodes add column model text");
    if (!nodeColumns.has("decision")) db.exec("alter table nodes add column decision text");
    return new BuddyDb(db);
  }

  close() { this.db.close(); }
  event(runId: string, type: string, nodeId?: string, data: unknown = {}) {
    this.db.query("insert into events(run_id,type,node_id,data,created_at) values(?,?,?,?,?)")
      .run(runId, type, nodeId ?? null, JSON.stringify(data), new Date().toISOString());
  }
  getRun(id: string) { return this.db.query<RunRow, [string]>("select * from runs where id=?").get(id); }
  listRuns(graphId?: string, status?: string) {
    if (graphId && status) return this.db.query<RunRow, [string, string]>("select * from runs where graph_id=? and status=? order by created_at desc").all(graphId, status);
    if (graphId) return this.db.query<RunRow, [string]>("select * from runs where graph_id=? order by created_at desc").all(graphId);
    if (status) return this.db.query<RunRow, [string]>("select * from runs where status=? order by created_at desc").all(status);
    return this.db.query<RunRow, []>("select * from runs order by created_at desc").all();
  }
  listNodes(id: string) { return this.db.query<NodeRow, [string]>("select * from nodes where run_id=? order by rowid").all(id); }
  listAttempts(runId: string, nodeId: string) { return this.db.query<AttemptRow, [string, string]>("select * from attempts where run_id=? and node_id=? order by number").all(runId, nodeId); }
  listArtifacts(runId: string, nodeId?: string) {
    return nodeId
      ? this.db.query<ArtifactRow, [string, string]>("select * from artifacts where run_id=? and node_id=? order by created_at").all(runId, nodeId)
      : this.db.query<ArtifactRow, [string]>("select * from artifacts where run_id=? order by created_at").all(runId);
  }
  listEvents(id: string) { return this.db.query<EventRow, [string]>("select * from events where run_id=? order by sequence").all(id); }
  listEventsAfter(id: string, sequence: number) { return this.db.query<EventRow, [string, number]>("select * from events where run_id=? and sequence>? order by sequence").all(id, sequence); }
  getArtifact(id: string) { return this.db.query<ArtifactRow, [string]>("select * from artifacts where id=?").get(id); }
  getApproval(id: string) { return this.db.query<ApprovalRow, [string]>("select * from approvals where run_id=?").get(id); }
  listApprovalGates(id: string) { return this.db.query<ApprovalGateRow, [string]>("select * from approval_gates where run_id=? order by rowid").all(id); }
  pendingApprovalGates(id: string) { return this.db.query<ApprovalGateRow, [string]>("select * from approval_gates where run_id=? and status='WAITING_APPROVAL' order by rowid").all(id); }
  waitForApproval(id: string, nodeId: string, title: string) {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.query("insert or ignore into approval_gates values(?,?,?,?,?,?,?,?)").run(id, nodeId, title, "WAITING_APPROVAL", null, null, now, null);
      this.db.query("update nodes set status='WAITING_APPROVAL',activity=? where run_id=? and node_id=?").run(title, id, nodeId);
      this.db.query("update runs set status='WAITING_APPROVAL' where id=?").run(id);
      this.event(id, "gate.waiting_approval", nodeId, { title });
    })();
  }
  decideGate(id: string, decision: ApprovalDecision, actor: string, comment?: string, nodeId?: string) {
    const run = this.getRun(id); if (!run) throw new Error(`Unknown run: ${id}`);
    if (run.status !== "WAITING_APPROVAL") throw new Error(`Run is not waiting for approval: ${run.status}`);
    const pending = this.pendingApprovalGates(id);
    const gate = nodeId ? pending.find((item) => item.node_id === nodeId) : pending.length === 1 ? pending[0] : undefined;
    if (!gate) throw new Error(nodeId ? `Gate is not waiting for approval: ${nodeId}` : `Specify --gate; waiting gates: ${pending.map((item) => item.node_id).join(", ") || "none"}`);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.query("update approval_gates set status=?,actor=?,comment=?,decided_at=? where run_id=? and node_id=? and status='WAITING_APPROVAL'").run(decision, actor, comment ?? null, now, id, gate.node_id);
      if (decision === "APPROVED") {
        this.db.query("update nodes set status='SUCCEEDED',finished_at=?,activity='Approved',summary=? where run_id=? and node_id=?").run(now, comment ?? "Human approval granted", id, gate.node_id);
        const remaining = this.pendingApprovalGates(id).length;
        this.db.query("update runs set status=?,finished_at=null where id=?").run(remaining ? "WAITING_APPROVAL" : "PENDING", id);
      } else {
        this.db.query("update nodes set status='CANCELED',finished_at=?,summary=? where run_id=? and node_id=?").run(now, comment ?? decision.replaceAll("_", " "), id, gate.node_id);
        this.db.query("update nodes set status='CANCELED',finished_at=? where run_id=? and status='PENDING'").run(now, id);
        this.db.query("update runs set status=?,finished_at=? where id=?").run(decision, now, id);
      }
      this.event(id, `gate.${decision.toLowerCase()}`, gate.node_id, { actor, comment, title: gate.title });
    })();
    return gate;
  }
  cancel(id: string) {
    const now = new Date().toISOString();
    this.db.transaction(() => {
      const run = this.getRun(id); if (!run) throw new Error(`Unknown run: ${id}`);
      if (run.status !== "PENDING" && run.status !== "RUNNING") throw new Error(`Run cannot be canceled: ${run.status}`);
      this.db.query("update runs set status='CANCELED',finished_at=? where id=?").run(now, id);
      this.db.query("update nodes set status='CANCELED',finished_at=? where run_id=? and status in ('PENDING','RUNNING')").run(now, id);
      this.event(id, "run.cancel_requested");
    })();
  }
  resume(id: string) {
    const now = new Date().toISOString(), error = "Interrupted before resume";
    this.db.transaction(() => {
      const run = this.getRun(id); if (!run) throw new Error(`Unknown run: ${id}`);
      if (!(["PENDING", "RUNNING", "FAILED"] as string[]).includes(run.status)) throw new Error(`Run cannot be resumed: ${run.status}`);
      if (run.status === "FAILED") {
        this.db.query("update attempts set status='RETRY_REQUESTED' where run_id=? and status='FAILED' and exists (select 1 from nodes where nodes.run_id=attempts.run_id and nodes.node_id=attempts.node_id and nodes.attempt=attempts.number and nodes.status='FAILED')").run(id);
        this.db.query("update nodes set status='PENDING',finished_at=null,activity=null where run_id=? and status='FAILED'").run(id);
      }
      this.db.query("update attempts set status='FAILED',finished_at=?,error=? where run_id=? and status='RUNNING'").run(now, error, id);
      this.db.query("update nodes set status='PENDING',finished_at=null,error=?,activity=null where run_id=? and status='RUNNING'").run(error, id);
      this.db.query("update runs set status='PENDING',finished_at=null,error=null where id=?").run(id);
      this.event(id, "run.resumed", undefined, { previousStatus: run.status });
    })();
  }
  decide(id: string, decision: ApprovalDecision, actor: string, comment?: string) {
    const run = this.getRun(id); if (!run) throw new Error(`Unknown run: ${id}`);
    if (run.status !== "WAITING_APPROVAL") throw new Error(`Run is not waiting for approval: ${run.status}`);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      this.db.query("insert into approvals values(?,?,?,?,?)").run(id, decision, actor, comment ?? null, now);
      this.db.query("update runs set status=?,finished_at=? where id=?").run(decision === "APPROVED" ? "SUCCEEDED" : decision, now, id);
      this.event(id, `run.${decision.toLowerCase()}`, undefined, { actor, comment });
    })();
  }
}
