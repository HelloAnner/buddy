import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const Identifier = Type.String({ pattern: "^[a-z][a-z0-9_-]*$" });
const InputSchema = Type.Object({
  type: Type.Union([Type.Literal("string"), Type.Literal("file"), Type.Literal("number"), Type.Literal("integer"), Type.Literal("boolean"), Type.Literal("enum"), Type.Literal("json")]),
  required: Type.Optional(Type.Boolean()),
  description: Type.Optional(Type.String()),
  default: Type.Optional(Type.Unknown()),
  values: Type.Optional(Type.Array(Type.String(), { minItems: 1, uniqueItems: true })),
  pattern: Type.Optional(Type.String()),
  minimum: Type.Optional(Type.Number()),
  maximum: Type.Optional(Type.Number()),
  extensions: Type.Optional(Type.Array(Type.String())),
  maxBytes: Type.Optional(Type.Integer({ minimum: 1 })),
});
const OutputSchema = Type.Object({
  required: Type.Optional(Type.Boolean()),
  mediaType: Type.Optional(Type.String()),
  maxBytes: Type.Optional(Type.Integer({ minimum: 1 })),
});
const NodeSchema = Type.Object({
  type: Type.Optional(Type.Literal("approval")),
  title: Type.Optional(Type.String()),
  agent: Type.Optional(Identifier),
  agentVersion: Type.Optional(Type.String({ pattern: "^[0-9A-Za-z][0-9A-Za-z._-]*$" })),
  prompt: Type.Optional(Type.String({ pattern: "^\\./" })),
  dependsOn: Type.Optional(Type.Array(Identifier, { uniqueItems: true })),
  tools: Type.Optional(Type.Array(Type.String(), { uniqueItems: true })),
  outputs: Type.Optional(Type.Record(Identifier, OutputSchema)),
  requireDecision: Type.Optional(Type.Boolean()),
  retry: Type.Optional(Type.Object({ maxAttempts: Type.Integer({ minimum: 1, maximum: 20 }) })),
  timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 86400 })),
});
export const GraphSchema = Type.Object({
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }),
  name: Type.Optional(Type.String()),
  version: Type.String({ pattern: "^[0-9A-Za-z][0-9A-Za-z._-]*$" }),
  description: Type.Optional(Type.String()),
  tags: Type.Optional(Type.Array(Type.String(), { uniqueItems: true })),
  inputs: Type.Optional(Type.Record(Identifier, InputSchema)),
  nodes: Type.Record(Identifier, NodeSchema),
  deliverables: Type.Optional(Type.Array(Type.String({ pattern: "^[a-z][a-z0-9_-]*/[a-z][a-z0-9_-]*$" }), { uniqueItems: true })),
  approval: Type.Optional(Type.Object({
    required: Type.Boolean(),
    title: Type.Optional(Type.String()),
  })),
});
export const AgentSchema = Type.Object({
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }),
  name: Type.Optional(Type.String()),
  version: Type.String({ pattern: "^[0-9A-Za-z][0-9A-Za-z._-]*$" }),
  systemPrompt: Type.Optional(Type.String({ pattern: "^\\./" })),
  model: Type.Optional(Type.String({ pattern: "^(default|[^/]+/[^/]+)$" })),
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
  version: Type.String({ pattern: "^[0-9A-Za-z][0-9A-Za-z._-]*$" }),
  entry: Type.String({ pattern: "^\\./" }),
  description: Type.String(),
  permissions: Type.Optional(Type.Array(Type.String())),
});

export type GraphDefinition = Static<typeof GraphSchema>;
export type GraphNode = GraphDefinition["nodes"][string];
export type AgentNode = GraphNode & { agent: string; type?: undefined };
export function isApprovalNode(node: GraphNode): node is GraphNode & { type: "approval" } { return node.type === "approval"; }
export function isAgentNode(node: GraphNode): node is AgentNode { return node.type !== "approval" && typeof node.agent === "string"; }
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
  const relatives = kind === "graph" ? Object.values((value as GraphDefinition).nodes).map((node) => node.prompt)
    : kind === "agent" ? [(value as AgentDefinition).systemPrompt] : [(value as ToolManifest).entry];
  const base = dirname(resolve(file));
  for (const relative of relatives.filter((path): path is string => Boolean(path))) {
    const target = resolve(base, relative);
    if (!target.startsWith(`${base}/`)) throw new Error(`Path escapes definition package: ${relative}`);
    if (!await Bun.file(target).exists()) throw new Error(`Referenced file does not exist: ${relative}`);
  }
  return value as never;
}

export function validateDag(graph: GraphDefinition): void {
  const safeId = /^[a-z][a-z0-9_-]*$/; const nodes = Object.keys(graph.nodes);
  for (const id of nodes) if (!safeId.test(id)) throw new Error(`Unsafe node ID: ${id}`);
  for (const [id, node] of Object.entries(graph.nodes)) {
    if (isApprovalNode(node)) {
      if (node.agent || node.prompt || node.tools || node.outputs || node.requireDecision || node.retry || node.timeoutSeconds) throw new Error(`Approval node ${id} cannot execute an Agent`);
    } else {
      if (!node.agent) throw new Error(`Agent node ${id} requires an agent`);
      if (node.title) throw new Error(`Agent node ${id} cannot have an approval title`);
    }
  }
  for (const name of Object.keys(graph.inputs ?? {})) if (!safeId.test(name)) throw new Error(`Unsafe input ID: ${name}`);
  for (const [nodeId, node] of Object.entries(graph.nodes)) for (const name of Object.keys(node.outputs ?? {})) if (!safeId.test(name)) throw new Error(`Unsafe output ID: ${nodeId}/${name}`);
  for (const [name, input] of Object.entries(graph.inputs ?? {})) {
    if (input.type === "enum" && !input.values?.length) throw new Error(`Enum input ${name} requires values`);
    if (input.type !== "enum" && input.values) throw new Error(`Input ${name} values are only valid for enum`);
    if (input.minimum !== undefined && input.maximum !== undefined && input.minimum > input.maximum) throw new Error(`Input ${name} minimum exceeds maximum`);
    if (input.pattern) try { new RegExp(input.pattern); } catch { throw new Error(`Input ${name} has invalid pattern`); }
    if (input.default !== undefined && input.required) throw new Error(`Input ${name} cannot be required and have a default`);
    if (input.default !== undefined) {
      if (input.type === "file") throw new Error(`File input ${name} cannot have a default`);
      if (input.type === "enum" && !input.values?.includes(input.default as string)) throw new Error(`Input ${name} default is not an allowed enum value`);
      if (input.type === "number" && typeof input.default !== "number" || input.type === "integer" && !Number.isInteger(input.default) || input.type === "boolean" && typeof input.default !== "boolean" || input.type === "string" && typeof input.default !== "string") throw new Error(`Input ${name} default does not match type ${input.type}`);
      if (["number", "integer"].includes(input.type) && (input.minimum !== undefined && (input.default as number) < input.minimum || input.maximum !== undefined && (input.default as number) > input.maximum)) throw new Error(`Input ${name} default is outside the allowed range`);
    }
    if (input.extensions?.some((extension) => !/^\.[A-Za-z0-9]+$/.test(extension))) throw new Error(`Input ${name} has an invalid extension constraint`);
  }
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
  for (const deliverable of graph.deliverables ?? []) {
    const [nodeId, output] = deliverable.split("/");
    if (!graph.nodes[nodeId]) throw new Error(`Deliverable references unknown node: ${deliverable}`);
    if (!graph.nodes[nodeId].outputs?.[output]) throw new Error(`Deliverable references undeclared output: ${deliverable}`);
  }
}

export interface GraphDiagnostic { level: "ok" | "error"; resource: string; message: string }

export class DefinitionStore {
  constructor(readonly home: string) {}
  private root(kind: DefinitionKind) { return join(this.home, "definitions", `${kind}s`); }
  file(kind: DefinitionKind, id: string) { return join(this.root(kind), id, `${kind}.json`); }

  async list(kind: DefinitionKind): Promise<string[]> {
    await mkdir(this.root(kind), { recursive: true });
    const entries = await readdir(this.root(kind), { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
  }

  load(kind: "graph", id: string): Promise<GraphDefinition>;
  load(kind: "agent", id: string): Promise<AgentDefinition>;
  load(kind: "tool", id: string): Promise<ToolManifest>;
  load(kind: DefinitionKind, id: string) { return readDefinition(kind as never, this.file(kind, id)); }

  async diagnoseGraph(graph: GraphDefinition): Promise<GraphDiagnostic[]> {
    const diagnostics: GraphDiagnostic[] = [];
    for (const [nodeId, node] of Object.entries(graph.nodes)) {
      if (isApprovalNode(node)) { diagnostics.push({ level: "ok", resource: `node:${nodeId}`, message: "Human approval gate" }); continue; }
      if (!isAgentNode(node)) continue;
      let agent: AgentDefinition;
      try { agent = await this.load("agent", node.agent); diagnostics.push({ level: "ok", resource: `node:${nodeId}`, message: `Agent ${node.agent} is installed` }); }
      catch { diagnostics.push({ level: "error", resource: `node:${nodeId}`, message: `Missing Agent: ${node.agent}` }); continue; }
      if (node.agentVersion && node.agentVersion !== agent.version) diagnostics.push({ level: "error", resource: `node:${nodeId}`, message: `Agent ${agent.id} version ${agent.version} does not match required ${node.agentVersion}` });
      const allowed = new Set(agent.tools ?? []);
      for (const tool of node.tools ?? []) if (!allowed.has(tool)) diagnostics.push({ level: "error", resource: `node:${nodeId}`, message: `Tool ${tool} is not allowed by Agent ${agent.id}` });
      for (const tool of agent.tools ?? []) {
        if (["read", "write", "edit", "bash", "grep", "find", "ls", "graph_submit"].includes(tool)) continue;
        try { await this.load("tool", tool); diagnostics.push({ level: "ok", resource: `agent:${agent.id}`, message: `Tool ${tool} is installed` }); }
        catch { diagnostics.push({ level: "error", resource: `agent:${agent.id}`, message: `Missing Tool: ${tool}` }); }
      }
      for (const skill of agent.skills ?? []) {
        if (await Bun.file(join(this.home, "definitions", "skills", skill, "SKILL.md")).exists()) diagnostics.push({ level: "ok", resource: `agent:${agent.id}`, message: `Skill ${skill} is installed` });
        else diagnostics.push({ level: "error", resource: `agent:${agent.id}`, message: `Missing Skill: ${skill}` });
      }
    }
    return diagnostics;
  }

  async install(kind: DefinitionKind, source: string, overwrite = false): Promise<string> {
    const sourceFile = resolve(source);
    const definition = await readDefinition(kind as never, sourceFile) as GraphDefinition | AgentDefinition | ToolManifest;
    if (kind === "graph") {
      const errors = (await this.diagnoseGraph(definition as GraphDefinition)).filter((item) => item.level === "error");
      if (errors.length) throw new Error(`Workflow dependencies are invalid:\n${errors.map((item) => `- ${item.resource}: ${item.message}`).join("\n")}`);
    }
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
    if (overwrite && await Bun.file(this.file(kind, definition.id)).exists()) {
      const current = await this.load(kind as never, definition.id) as { version: string };
      const archive = join(this.root(kind), ".history", definition.id, `${current.version}-${new Date().toISOString().replaceAll(":", "-")}`);
      await mkdir(dirname(archive), { recursive: true }); await cp(target, archive, { recursive: true });
      await rm(target, { recursive: true, force: true });
    }
    await rename(staging, target);
    return definition.id;
  }

  async history(kind: DefinitionKind, id: string): Promise<string[]> {
    const directory = join(this.root(kind), ".history", id); await mkdir(directory, { recursive: true });
    return (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse();
  }
  async rollback(kind: DefinitionKind, id: string, revision: string): Promise<void> {
    const file = join(this.root(kind), ".history", id, revision, `${kind}.json`);
    if (!await Bun.file(file).exists()) throw new Error(`Unknown ${kind} revision: ${revision}`);
    await this.install(kind, file, true);
  }

  async remove(kind: DefinitionKind, id: string): Promise<void> {
    await Promise.all([rm(join(this.root(kind), id), { recursive: true, force: true }), rm(join(this.root(kind), ".history", id), { recursive: true, force: true })]);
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
