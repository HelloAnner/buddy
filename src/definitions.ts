import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const InputSchema = Type.Object({
  type: Type.Union([Type.Literal("string"), Type.Literal("file")]),
  required: Type.Optional(Type.Boolean()),
  description: Type.Optional(Type.String()),
});
const NodeSchema = Type.Object({
  agent: Type.String(),
  prompt: Type.Optional(Type.String()),
  dependsOn: Type.Optional(Type.Array(Type.String())),
  tools: Type.Optional(Type.Array(Type.String())),
  retry: Type.Optional(Type.Object({ maxAttempts: Type.Integer({ minimum: 1 }) })),
  timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1 })),
});
export const GraphSchema = Type.Object({
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }),
  name: Type.Optional(Type.String()),
  version: Type.String(),
  inputs: Type.Optional(Type.Record(Type.String(), InputSchema)),
  nodes: Type.Record(Type.String(), NodeSchema),
});
export const AgentSchema = Type.Object({
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }),
  name: Type.Optional(Type.String()),
  version: Type.String(),
  systemPrompt: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  thinkingLevel: Type.Optional(Type.Union([
    Type.Literal("off"), Type.Literal("minimal"), Type.Literal("low"), Type.Literal("medium"),
    Type.Literal("high"), Type.Literal("xhigh"), Type.Literal("max"),
  ])),
  tools: Type.Optional(Type.Array(Type.String())),
  skills: Type.Optional(Type.Array(Type.String())),
});
export const ToolSchema = Type.Object({
  id: Type.String({ pattern: "^[a-z][a-z0-9_]*$" }),
  name: Type.Optional(Type.String()),
  version: Type.String(),
  entry: Type.String({ pattern: "^\\./" }),
  description: Type.String(),
  permissions: Type.Optional(Type.Array(Type.String())),
});

export type GraphDefinition = Static<typeof GraphSchema>;
export type AgentDefinition = Static<typeof AgentSchema>;
export type ToolManifest = Static<typeof ToolSchema>;
export type DefinitionKind = "graph" | "agent" | "tool";

function assertSchema<T>(schema: any, value: unknown, label: string): asserts value is T {
  if (Value.Check(schema, value)) return;
  const errors = [...Value.Errors(schema, value)].map((e) => e.message).join("\n");
  throw new Error(`${label} is invalid:\n${errors}`);
}

export async function readDefinition<T extends DefinitionKind>(kind: T, file: string): Promise<T extends "graph" ? GraphDefinition : T extends "agent" ? AgentDefinition : ToolManifest> {
  const value: unknown = JSON.parse(await readFile(file, "utf8"));
  assertSchema(kind === "graph" ? GraphSchema : kind === "agent" ? AgentSchema : ToolSchema, value, file);
  if (kind === "graph") validateDag(value as GraphDefinition);
  return value as never;
}

export function validateDag(graph: GraphDefinition): void {
  const nodes = Object.keys(graph.nodes);
  if (!nodes.length) throw new Error("Graph must contain at least one node");
  const seen = new Set<string>();
  const active = new Set<string>();
  const visit = (id: string) => {
    if (!graph.nodes[id]) throw new Error(`Unknown node dependency: ${id}`);
    if (active.has(id)) throw new Error(`Graph contains a cycle at node: ${id}`);
    if (seen.has(id)) return;
    active.add(id);
    for (const dependency of graph.nodes[id].dependsOn ?? []) visit(dependency);
    active.delete(id);
    seen.add(id);
  };
  for (const id of nodes) visit(id);
}

export class DefinitionStore {
  constructor(readonly home: string) {}
  private root(kind: DefinitionKind) { return join(this.home, "definitions", `${kind}s`); }
  file(kind: DefinitionKind, id: string) { return join(this.root(kind), id, `${kind}.json`); }

  async list(kind: DefinitionKind): Promise<string[]> {
    await mkdir(this.root(kind), { recursive: true });
    const entries = await readdir(this.root(kind), { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  }

  load(kind: "graph", id: string): Promise<GraphDefinition>;
  load(kind: "agent", id: string): Promise<AgentDefinition>;
  load(kind: "tool", id: string): Promise<ToolManifest>;
  load(kind: DefinitionKind, id: string) { return readDefinition(kind as never, this.file(kind, id)); }

  async install(kind: DefinitionKind, source: string, overwrite = false): Promise<string> {
    const sourceFile = resolve(source);
    const definition = await readDefinition(kind as never, sourceFile) as GraphDefinition | AgentDefinition | ToolManifest;
    const target = join(this.root(kind), definition.id);
    const staging = `${target}.tmp-${crypto.randomUUID()}`;
    if (!overwrite && await Bun.file(this.file(kind, definition.id)).exists()) throw new Error(`${kind} already exists: ${definition.id}`);
    await mkdir(staging, { recursive: true });
    if (kind === "tool") await cp(dirname(sourceFile), staging, { recursive: true });
    else await cp(sourceFile, join(staging, `${kind}.json`));
    const relativeFiles = kind === "agent"
      ? [(definition as AgentDefinition).systemPrompt]
      : kind === "graph"
        ? Object.values((definition as GraphDefinition).nodes).map((node) => node.prompt)
        : [(definition as ToolManifest).entry];
    for (const relative of relativeFiles.filter((path): path is string => Boolean(path?.startsWith("./")))) {
      const from = resolve(dirname(sourceFile), relative);
      const to = resolve(staging, relative);
      if (!to.startsWith(`${staging}/`)) throw new Error(`Path escapes definition: ${relative}`);
      await mkdir(dirname(to), { recursive: true });
      await cp(from, to);
    }
    await mkdir(this.root(kind), { recursive: true });
    if (overwrite) await rm(target, { recursive: true, force: true });
    await rename(staging, target);
    return definition.id;
  }

  async remove(kind: DefinitionKind, id: string): Promise<void> {
    await rm(join(this.root(kind), id), { recursive: true, force: true });
  }

  async export(kind: DefinitionKind, id: string, destination?: string): Promise<string> {
    const source = join(this.root(kind), id);
    const target = resolve(destination ?? `${id}-${kind}`);
    await cp(source, target, { recursive: true, force: true });
    return target;
  }
}

export async function writeSchemas(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await Promise.all([
    writeFile(join(directory, "graph.schema.json"), `${JSON.stringify(GraphSchema, null, 2)}\n`),
    writeFile(join(directory, "agent.schema.json"), `${JSON.stringify(AgentSchema, null, 2)}\n`),
    writeFile(join(directory, "tool.schema.json"), `${JSON.stringify(ToolSchema, null, 2)}\n`),
  ]);
}
