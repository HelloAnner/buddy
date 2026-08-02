import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BuddyDb } from "../src/db.ts";
import { DefinitionStore } from "../src/definitions.ts";
import { mediaTypeMatches, Scheduler } from "../src/scheduler.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

test("accepts media type parameters added by runtime detection", () => {
  expect(mediaTypeMatches("application/json;charset=utf-8", "application/json")).toBeTrue();
  expect(mediaTypeMatches("text/markdown;charset=utf-8", "application/json")).toBeFalse();
});

test("normalizes typed inputs and applies defaults when creating a Run", async () => {
  const home = await mkdtemp(join(tmpdir(), "buddy-authoring-")); roots.push(home); const source = join(home, "source"); await mkdir(source);
  await writeFile(join(source, "agent.json"), JSON.stringify({ id: "worker", version: "1" }));
  await writeFile(join(source, "graph.json"), JSON.stringify({
    id: "typed", version: "1", inputs: {
      count: { type: "integer", minimum: 1, maximum: 5 }, enabled: { type: "boolean", default: true }, mode: { type: "enum", values: ["fast", "safe"] }, config: { type: "json" },
    }, nodes: { work: { agent: "worker" } },
  }));
  const store = new DefinitionStore(home); await store.install("agent", join(source, "agent.json")); await store.install("graph", join(source, "graph.json"));
  const db = await BuddyDb.open(home); const run = await new Scheduler(home, db).createRun("typed", {
    count: { kind: "string", value: "3" }, mode: { kind: "string", value: "safe" }, config: { kind: "string", value: "{\"retries\":2}" },
  });
  const inputs = JSON.parse(await Bun.file(join(home, "runtime", "runs", run, "inputs.json")).text());
  expect(inputs).toMatchObject({ count: { value: 3 }, enabled: { value: true }, mode: { value: "safe" }, config: { value: { retries: 2 } } }); db.close();

  const version2 = JSON.parse(await Bun.file(join(source, "graph.json")).text()); version2.version = "2"; await writeFile(join(source, "graph.json"), JSON.stringify(version2));
  await store.install("graph", join(source, "graph.json"), true); const revision = (await store.history("graph", "typed"))[0]!;
  expect(revision.startsWith("1-")).toBeTrue(); await store.rollback("graph", "typed", revision); expect((await store.load("graph", "typed")).version).toBe("1");
});
