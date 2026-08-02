import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BuddyDb } from "../src/db.ts";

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
