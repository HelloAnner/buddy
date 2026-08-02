import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuddyDb } from "../src/db.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

async function runningRun() {
  const home = await mkdtemp(join(tmpdir(), "buddy-control-")); roots.push(home);
  const db = await BuddyDb.open(home); const now = new Date().toISOString();
  db.db.query("insert into runs values(?,?,?,?,?,?,?,?,?)").run("run-1", "graph", "1", "revision", "RUNNING", now, now, null, null);
  db.db.query("insert into nodes(run_id,node_id,agent_id,status,attempt) values(?,?,?,?,?)").run("run-1", "work", "agent", "RUNNING", 1);
  db.db.query("insert into attempts values(?,?,?,?,?,?,?)").run("run-1", "work", 1, "RUNNING", now, null, null);
  return db;
}

test("cancels only active Runs and marks active Nodes", async () => {
  const db = await runningRun(); db.cancel("run-1");
  expect(db.getRun("run-1")?.status).toBe("CANCELED");
  expect(db.listNodes("run-1")[0]?.status).toBe("CANCELED");
  expect(() => db.cancel("run-1")).toThrow("cannot be canceled: CANCELED");
  expect(db.listEvents("run-1").filter((event) => event.type === "run.cancel_requested")).toHaveLength(1);
  db.close();
});

test("turns interrupted work into a retryable pending Node", async () => {
  const db = await runningRun(); db.resume("run-1");
  expect(db.getRun("run-1")?.status).toBe("PENDING");
  expect(db.listNodes("run-1")[0]).toMatchObject({ status: "PENDING", attempt: 1, error: "Interrupted before resume" });
  expect(db.listAttempts("run-1", "work")[0]).toMatchObject({ status: "FAILED", error: "Interrupted before resume" });
  expect(db.listEvents("run-1").at(-1)?.type).toBe("run.resumed");
  db.close();
});

test("makes a failed Node retryable when resuming its Run", async () => {
  const db = await runningRun();
  db.db.query("update runs set status='FAILED' where id='run-1'").run();
  db.db.query("update nodes set status='FAILED',error='protocol mismatch' where run_id='run-1'").run();
  db.db.query("update attempts set status='FAILED',error='protocol mismatch' where run_id='run-1'").run();
  db.resume("run-1");
  expect(db.getRun("run-1")?.status).toBe("PENDING");
  expect(db.listNodes("run-1")[0]?.status).toBe("PENDING");
  expect(db.listAttempts("run-1", "work")[0]?.status).toBe("RETRY_REQUESTED");
  db.close();
});
