import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buddyContext } from "../src/paths.ts";
import { DefinitionStore } from "../src/definitions.ts";
import { BuddyDb } from "../src/db.ts";
import { Scheduler } from "../src/scheduler.ts";
import { SkillStore } from "../src/skills.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));
const root = async () => { const value = await mkdtemp(join(tmpdir(), "buddy-project-")); roots.push(value); return value; };
const definition = async (home: string, kind: "graph" | "agent", id: string, value: object) => {
  const directory = join(home, "definitions", `${kind}s`, id); await mkdir(directory, { recursive: true }); await writeFile(join(directory, `${kind}.json`), JSON.stringify(value));
};

test("discovers the nearest project and excludes global home", async () => {
  const base = await root(), global = join(base, ".buddy"), project = join(base, "repo", ".buddy"), nested = join(base, "repo", "src", "deep");
  await mkdir(global); await mkdir(project, { recursive: true }); await mkdir(nested, { recursive: true });
  expect((await buddyContext({ cwd: nested, globalHome: global })).projectHome).toBe(project);
  expect((await buddyContext({ cwd: join(base, "other"), globalHome: global })).projectHome).toBeNull();
});

test("project definitions shadow global and snapshots record mixed provenance", async () => {
  const base = await root(), global = join(base, "global"), project = join(base, "repo", ".buddy"); await mkdir(project, { recursive: true });
  await definition(global, "agent", "worker", { id: "worker", version: "global" });
  await definition(global, "graph", "flow", { id: "flow", version: "global", nodes: { work: { agent: "worker" } } });
  await definition(project, "graph", "flow", { id: "flow", version: "project", nodes: { work: { agent: "worker" } } });
  const store = new DefinitionStore(global, project);
  expect((await store.resolve("graph", "flow")).scope).toBe("project");
  expect((await store.resolve("agent", "worker")).scope).toBe("global");
  const db = await BuddyDb.open(global); const run = await new Scheduler(global, db, undefined, store).createRun("flow", {}); db.close();
  const manifest = JSON.parse(await readFile(join(global, "runtime", "runs", run, "snapshot", "manifest.json"), "utf8"));
  expect(manifest.resources.map((item: any) => [item.kind, item.scope])).toEqual([["graph", "project"], ["agent", "global"]]);
  expect(await Bun.file(join(project, "runtime")).exists()).toBeFalse();
});

test("an invalid project package fails closed", async () => {
  const base = await root(), global = join(base, "global"), project = join(base, "project");
  await definition(global, "agent", "worker", { id: "worker", version: "1" }); await mkdir(join(project, "definitions", "agents", "worker"), { recursive: true });
  await expect(new DefinitionStore(global, project).load("agent", "worker")).rejects.toThrow();
});

test("rejects traversal IDs before resolution or Snapshot writes", async () => {
  const base = await root(), global = join(base, "global");
  await expect(new DefinitionStore(global).resolve("tool", "../../../outside")).rejects.toThrow("Invalid tool ID");
  await expect(new SkillStore(global).remove("../outside")).rejects.toThrow("Invalid skill ID");
  await definition(global, "agent", "worker", { id: "worker", version: "1", skills: ["../../../outside"] });
  await expect(new DefinitionStore(global).load("agent", "worker")).rejects.toThrow("invalid");
  expect(await Bun.file(join(base, "outside")).exists()).toBeFalse();
});

test("rejects project aliases and symlinked writable definition roots", async () => {
  const base = await root(), global = join(base, "global"), repo = join(base, "repo"); await mkdir(global); await mkdir(repo);
  await symlink(global, join(repo, ".buddy"));
  await expect(buddyContext({ cwd: repo, globalHome: global })).rejects.toThrow("symlink");
  await rm(join(repo, ".buddy")); await mkdir(join(repo, ".buddy"));
  await definition(global, "agent", "victim", { id: "victim", version: "1" });
  await symlink(join(global, "definitions"), join(repo, ".buddy", "definitions"));
  await expect(new DefinitionStore(global, join(repo, ".buddy")).remove("agent", "victim")).rejects.toThrow("symlink");
  expect(await Bun.file(join(global, "definitions", "agents", "victim", "agent.json")).exists()).toBeTrue();
});

test("rejects symlinks in resolved packages and embedded ID mismatches", async () => {
  const base = await root(), global = join(base, "global"), external = join(base, "prompt.txt"); await writeFile(external, "one");
  await definition(global, "agent", "worker", { id: "worker", version: "1", systemPrompt: "./SYSTEM.md" });
  await symlink(external, join(global, "definitions", "agents", "worker", "SYSTEM.md"));
  await expect(new DefinitionStore(global).resolve("agent", "worker")).rejects.toThrow(/symlink|regular file/);
  await rm(join(global, "definitions", "agents", "worker"), { recursive: true });
  await definition(global, "agent", "worker", { id: "different", version: "1" });
  await definition(global, "graph", "flow", { id: "different", version: "1", nodes: { gate: { type: "approval" } } });
  const toolDir = join(global, "definitions", "tools", "query"); await mkdir(toolDir, { recursive: true });
  await writeFile(join(toolDir, "tool.json"), JSON.stringify({ id: "different", version: "1", entry: "./index.ts", description: "test" })); await writeFile(join(toolDir, "index.ts"), "export default {};");
  for (const [kind, id] of [["agent", "worker"], ["graph", "flow"], ["tool", "query"]] as const) await expect(new DefinitionStore(global).resolve(kind, id)).rejects.toThrow("does not match");
  const skillDir = join(global, "definitions", "skills", "review"); await mkdir(skillDir, { recursive: true });
  await writeFile(join(skillDir, "SKILL.md"), "---\nname: different\ndescription: test\n---\n");
  await expect(new SkillStore(global).resolve("review")).rejects.toThrow("does not match");
});

test("doctor validates malformed project Skills and reports project provenance", async () => {
  const base = await root(), global = join(base, "global"), project = join(base, "project");
  await definition(global, "agent", "worker", { id: "worker", version: "1", skills: ["bad"] });
  const skillDir = join(project, "definitions", "skills", "bad"); await mkdir(skillDir, { recursive: true }); await writeFile(join(skillDir, "SKILL.md"), "not frontmatter");
  const diagnostics = await new DefinitionStore(global, project).diagnoseGraph({ id: "flow", version: "1", nodes: { work: { agent: "worker" } } });
  const bad = diagnostics.find((item) => item.kind === "skill");
  expect(bad?.level).toBe("error"); expect(bad?.scope).toBe("project"); expect(bad?.reason).toContain("frontmatter");
});

test("home remains global and corrupt Snapshot manifests fail inspection", async () => {
  const base = await root(), global = join(base, "global"), repo = join(base, "repo"), project = join(repo, ".buddy"); await mkdir(project, { recursive: true });
  const homeProc = Bun.spawn(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "home"], { cwd: repo, env: { ...process.env, BUDDY_HOME: global }, stdout: "pipe", stderr: "pipe" });
  expect((await new Response(homeProc.stdout).text()).trim()).toBe(global); expect(await homeProc.exited).toBe(0);
  await definition(global, "agent", "worker", { id: "worker", version: "1" }); await definition(global, "graph", "flow", { id: "flow", version: "1", nodes: { work: { agent: "worker" } } });
  const db = await BuddyDb.open(global); const run = await new Scheduler(global, db).createRun("flow", {}); db.close();
  await writeFile(join(global, "runtime", "runs", run, "snapshot", "manifest.json"), "{broken");
  const inspect = Bun.spawn(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "inspect", run, "--json"], { cwd: repo, env: { ...process.env, BUDDY_HOME: global }, stdout: "pipe", stderr: "pipe" });
  expect(await inspect.exited).not.toBe(0); expect(await new Response(inspect.stderr).text()).toContain("JSON");
});
