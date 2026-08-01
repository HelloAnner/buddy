import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export type RunStatus = "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELED";
export type NodeStatus = "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "SKIPPED" | "CANCELED";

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
}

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
    `);
    return new BuddyDb(db);
  }

  close() { this.db.close(); }
  event(runId: string, type: string, nodeId?: string, data: unknown = {}) {
    this.db.query("insert into events(run_id,type,node_id,data,created_at) values(?,?,?,?,?)")
      .run(runId, type, nodeId ?? null, JSON.stringify(data), new Date().toISOString());
  }
  getRun(id: string) { return this.db.query<RunRow, [string]>("select * from runs where id=?").get(id); }
  listNodes(id: string) { return this.db.query<NodeRow, [string]>("select * from nodes where run_id=? order by rowid").all(id); }
  listEvents(id: string) { return this.db.query("select * from events where run_id=? order by sequence").all(id); }
}
