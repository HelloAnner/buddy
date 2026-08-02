import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DefinitionStore, validateDag, type GraphDefinition } from "../src/definitions.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

describe("definitions", () => {
  test("rejects cycles", () => {
    const graph = { id: "cycle", version: "1", nodes: { a: { agent: "x", dependsOn: ["b"] }, b: { agent: "x", dependsOn: ["a"] } } } satisfies GraphDefinition;
    expect(() => validateDag(graph)).toThrow("cycle");
  });

  test("rejects invalid input and output contracts", () => {
    expect(() => validateDag({ id: "demo", version: "1", nodes: { "../../escape": { agent: "worker" } } })).toThrow("Unsafe node ID");
    expect(() => validateDag({ id: "demo", version: "1", nodes: { work: { agent: "worker", outputs: { report: {} } } }, deliverables: ["work/missing"] })).toThrow("undeclared output");
    expect(() => validateDag({ id: "demo", version: "1", inputs: { mode: { type: "enum" } }, nodes: { work: { agent: "worker" } } })).toThrow("requires values");
    expect(() => validateDag({ id: "demo", version: "1", nodes: { work: {} } })).toThrow("requires an agent");
    expect(() => validateDag({ id: "demo", version: "1", nodes: { approve: { type: "approval", agent: "worker" } } })).toThrow("cannot execute an Agent");
  });

  test("accepts explicit approval nodes without installed Agents", async () => {
    const root = await mkdtemp(join(tmpdir(), "buddy-test-")); roots.push(root); const source = join(root, "source"); await mkdir(source);
    await writeFile(join(source, "graph.json"), JSON.stringify({ id: "gated", version: "1", nodes: { approve: { type: "approval", title: "Approve report" } } }));
    const store = new DefinitionStore(join(root, "home"));
    expect(await store.install("graph", join(source, "graph.json"))).toBe("gated");
  });

  test("rejects a workflow whose installed resources are missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "buddy-test-")); roots.push(root); const source = join(root, "source"); await mkdir(source);
    await writeFile(join(source, "graph.json"), JSON.stringify({ id: "demo", version: "1", nodes: { work: { agent: "missing" } } }));
    await expect(new DefinitionStore(join(root, "home")).install("graph", join(source, "graph.json"))).rejects.toThrow("Missing Agent");
  });

  test("installs a custom tool package", async () => {
    const root = await mkdtemp(join(tmpdir(), "buddy-test-")); roots.push(root);
    const source = join(root, "tool"); await mkdir(source, { recursive: true });
    await writeFile(join(source, "tool.json"), JSON.stringify({ id: "echo_text", version: "1.0.0", entry: "./index.ts", description: "Echo text" }));
    await writeFile(join(source, "index.ts"), "export default () => ({ name: 'echo_text' });\n");
    const store = new DefinitionStore(join(root, "home"));
    expect(await store.install("tool", join(source, "tool.json"))).toBe("echo_text");
    expect((await store.load("tool", "echo_text")).entry).toBe("./index.ts");
    expect(await Bun.file(join(root, "home", "definitions", "tools", "echo_text", "index.ts")).exists()).toBeTrue();
  });

  test("installs a graph with its prompt", async () => {
    const root = await mkdtemp(join(tmpdir(), "buddy-test-")); roots.push(root);
    const source = join(root, "source"); await mkdir(join(source, "prompts"), { recursive: true });
    await writeFile(join(source, "agent.json"), JSON.stringify({ id: "worker", version: "1.0.0" }));
    await writeFile(join(source, "graph.json"), JSON.stringify({ id: "demo", version: "1.0.0", nodes: { work: { agent: "worker", prompt: "./prompts/work.md" } } }));
    await writeFile(join(source, "prompts", "work.md"), "Do work");
    const store = new DefinitionStore(join(root, "home"));
    await store.install("agent", join(source, "agent.json"));
    expect(await store.install("graph", join(source, "graph.json"))).toBe("demo");
    expect(await store.list("graph")).toEqual(["demo"]);
    expect((await store.load("graph", "demo")).nodes.work.agent).toBe("worker");
    expect(await Bun.file(join(root, "home", "definitions", "graphs", "demo", "prompts", "work.md")).text()).toBe("Do work");
  });
});
