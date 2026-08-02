import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BuddyDb } from "../src/db.ts";
import { DefinitionStore } from "../src/definitions.ts";
import { Scheduler } from "../src/scheduler.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

test("records a durable human approval and completes the Run", async () => {
  const home = await mkdtemp(join(tmpdir(), "buddy-approval-")); roots.push(home); const db = await BuddyDb.open(home);
  db.db.query("insert into runs values(?,?,?,?,?,?,?,?,?)").run("run-1", "graph", "1", "revision", "WAITING_APPROVAL", new Date().toISOString(), null, null, null);
  db.decide("run-1", "APPROVED", "reviewer@example.com", "Evidence reviewed");
  expect(db.getRun("run-1")?.status).toBe("SUCCEEDED");
  expect(db.getApproval("run-1")).toMatchObject({ decision: "APPROVED", actor: "reviewer@example.com", comment: "Evidence reviewed" });
  expect(db.listEvents("run-1").at(-1)?.type).toBe("run.approved");
  db.close();
});

test("keeps request-changes distinct from rejection", async () => {
  const home = await mkdtemp(join(tmpdir(), "buddy-approval-")); roots.push(home); const db = await BuddyDb.open(home);
  db.db.query("insert into runs values(?,?,?,?,?,?,?,?,?)").run("run-changes", "graph", "1", "revision", "WAITING_APPROVAL", new Date().toISOString(), null, null, null);
  db.decide("run-changes", "CHANGES_REQUESTED", "reviewer");
  expect(db.getRun("run-changes")?.status).toBe("CHANGES_REQUESTED"); db.close();
});

test("rejects approval when the Run is not waiting", async () => {
  const home = await mkdtemp(join(tmpdir(), "buddy-approval-")); roots.push(home); const db = await BuddyDb.open(home);
  db.db.query("insert into runs values(?,?,?,?,?,?,?,?,?)").run("run-2", "graph", "1", "revision", "RUNNING", new Date().toISOString(), null, null, null);
  expect(() => db.decide("run-2", "REJECTED", "reviewer")).toThrow("not waiting"); db.close();
});

test("pauses and resumes through multiple approval nodes", async () => {
  const home = await mkdtemp(join(tmpdir(), "buddy-approval-")); roots.push(home); const source = join(home, "source"); await mkdir(source);
  await writeFile(join(source, "graph.json"), JSON.stringify({
    id: "gated", version: "1", nodes: {
      analysis_gate: { type: "approval", title: "Approve analysis" },
      pr_gate: { type: "approval", title: "Approve PR", dependsOn: ["analysis_gate"] },
    },
  }));
  const store = new DefinitionStore(home); await store.install("graph", join(source, "graph.json"));
  const db = await BuddyDb.open(home); const scheduler = new Scheduler(home, db); const run = await scheduler.createRun("gated", {});
  await scheduler.execute(run);
  expect(db.getRun(run)?.status).toBe("WAITING_APPROVAL");
  expect(db.pendingApprovalGates(run).map((gate) => gate.node_id)).toEqual(["analysis_gate"]);

  db.decideGate(run, "APPROVED", "anner", "Root cause confirmed"); await scheduler.execute(run, true);
  expect(db.pendingApprovalGates(run).map((gate) => gate.node_id)).toEqual(["pr_gate"]);

  db.decideGate(run, "APPROVED", "anner"); await scheduler.execute(run, true);
  expect(db.getRun(run)?.status).toBe("SUCCEEDED");
  expect(db.listApprovalGates(run).map((gate) => gate.status)).toEqual(["APPROVED", "APPROVED"]);
  db.close();
});
