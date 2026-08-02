import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Type } from "typebox";
import { readSkill } from "./skills.ts";
import {
  createAgentSession,
  createSyntheticSourceInfo,
  DefaultResourceLoader,
  defineTool,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type Skill,
} from "@earendil-works/pi-coding-agent";

export interface WorkerJob {
  cwd: string;
  agentDir: string;
  systemPrompt: string;
  prompt: string;
  tools: string[];
  skills: Array<{ id: string; file: string }>;
  customTools: Array<{ id: string; manifest: string }>;
  model?: string;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
}
export interface Submission {
  status: string;
  summary: string;
  decision?: "approve" | "changes_required" | "reject";
  findings?: Array<{ severity: string; title: string; evidence?: string }>;
  outputs: Record<string, string>;
}

export const submissionSucceeded = (status: string) => status !== "failure";

const emit = (value: unknown) => {
  let line: string;
  try { line = JSON.stringify(value); } catch { line = JSON.stringify({ type: "worker.serialization_error" }); }
  // ponytail: bounded event records; move large payloads to artifact storage if 100 KB is insufficient.
  if (line.length > 100_000) line = JSON.stringify({ type: "worker.payload_truncated", preview: line.slice(0, 100_000) });
  process.stdout.write(`${line}\n`);
};

export async function runWorker(jobFile: string): Promise<void> {
  const job = JSON.parse(await readFile(jobFile, "utf8")) as WorkerJob;
  let submission: Submission | undefined;
  const submit = defineTool({
    name: "graph_submit",
    label: "Submit Node Result",
    description: "Submit this workflow node's final output files. Paths must be relative to the attempt outbox directory.",
    parameters: Type.Object({
      status: Type.Union([Type.Literal("success"), Type.Literal("failure")]),
      summary: Type.String({ minLength: 1 }),
      decision: Type.Optional(Type.Union([Type.Literal("approve"), Type.Literal("changes_required"), Type.Literal("reject")])),
      findings: Type.Optional(Type.Array(Type.Object({
        severity: Type.String(), title: Type.String(), evidence: Type.Optional(Type.String()),
      }))),
      outputs: Type.Record(Type.String(), Type.String()),
    }),
    execute: async (_id, params) => {
      submission = params;
      return { content: [{ type: "text", text: "Submission received." }], details: params, terminate: true };
    },
  });
  const customTools = await Promise.all(job.customTools.map(async ({ id, manifest }) => {
    const metadata = JSON.parse(await readFile(manifest, "utf8")) as { id: string; entry: string };
    if (metadata.id !== id) throw new Error(`Tool manifest ID mismatch: ${id}`);
    const root = dirname(manifest);
    const entry = resolve(root, metadata.entry);
    if (!entry.startsWith(`${root}/`)) throw new Error(`Tool entry escapes package: ${metadata.entry}`);
    const module = await import(`${pathToFileURL(entry).href}?revision=${crypto.randomUUID()}`) as {
      default?: (api: { defineTool: typeof defineTool; Type: typeof Type }) => unknown;
    };
    if (typeof module.default !== "function") throw new Error(`Tool ${id} must default-export a factory function`);
    const tool = module.default({ defineTool, Type }) as { name?: string };
    if (tool?.name !== id) throw new Error(`Tool ${id} exports name ${tool?.name ?? "(missing)"}`);
    return tool;
  }));
  const skills: Skill[] = await Promise.all(job.skills.map(async ({ id, file }) => {
    const skill = await readSkill(file);
    if (skill.name !== id) throw new Error(`Skill name mismatch: ${id}`);
    return {
      name: id,
      description: skill.description,
      filePath: file,
      baseDir: skill.baseDir,
      sourceInfo: createSyntheticSourceInfo(file, { source: "buddy" }),
      disableModelInvocation: false,
    };
  }));
  const settings = SettingsManager.inMemory({ retry: { enabled: true, maxRetries: 2 } });
  const loader = new DefaultResourceLoader({
    cwd: job.cwd,
    agentDir: job.agentDir,
    settingsManager: settings,
    systemPromptOverride: (base) => `${base}\n\n${job.systemPrompt}\n\nYou are executing one Buddy workflow node. The current directory is the Attempt workspace. Read frozen inputs from ../input, write deliverables to ../outbox, and finish by calling graph_submit with a self-contained summary and paths relative to that outbox.`,
    skillsOverride: () => ({ skills, diagnostics: [] }),
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    promptsOverride: () => ({ prompts: [], diagnostics: [] }),
    additionalExtensionPaths: [],
  });
  await loader.reload();
  const modelRuntime = await ModelRuntime.create({
    authPath: resolve(job.agentDir, "auth.json"),
    modelsPath: resolve(job.agentDir, "models.json"),
  });
  let model;
  if (job.model && job.model !== "default") {
    const slash = job.model.indexOf("/");
    if (slash < 1) throw new Error(`Model must be provider/model: ${job.model}`);
    model = modelRuntime.getModel(job.model.slice(0, slash), job.model.slice(slash + 1));
    if (!model) throw new Error(`Unknown model: ${job.model}`);
  }
  const { session } = await createAgentSession({
    cwd: job.cwd,
    agentDir: job.agentDir,
    model,
    thinkingLevel: job.thinkingLevel,
    modelRuntime,
    tools: [...new Set([...job.tools, "graph_submit"])],
    customTools: [submit, ...customTools] as never[],
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(job.cwd),
    settingsManager: settings,
  });
  session.subscribe((event) => {
    if (event.type === "tool_execution_start") {
      emit({ type: "tool.started", toolCallId: event.toolCallId, tool: event.toolName, args: event.args });
      emit({ type: "activity", activity: `Running ${event.toolName}` });
    }
    if (event.type === "tool_execution_end") {
      emit({ type: "tool.finished", toolCallId: event.toolCallId, tool: event.toolName, result: event.result, isError: event.isError });
      emit({ type: "activity", activity: `${event.toolName} ${event.isError ? "failed" : "completed"}` });
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      const message = event.message as typeof event.message & { content?: Array<{ type?: string; text?: string }>; usage?: unknown; stopReason?: string };
      const text = Array.isArray(message.content) ? message.content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n") : "";
      if (text) emit({ type: "agent.message", text, usage: message.usage, stopReason: message.stopReason });
    }
    if (event.type === "auto_retry_start") emit({ type: "model.retry", attempt: event.attempt, error: event.errorMessage });
  });
  try {
    await session.prompt(job.prompt);
    if (!submission) {
      emit({ type: "activity", activity: "Requesting required structured submission" });
      await session.prompt("The node is not complete until you write its output files and call graph_submit with a self-contained summary. Do that now; do not answer with prose only.");
    }
    if (!submission) {
      const last = [...session.messages].reverse().find((message) => message.role === "assistant");
      throw new Error(`Agent finished without calling graph_submit${session.agent.state.errorMessage ? `: ${session.agent.state.errorMessage}` : last ? `: ${JSON.stringify(last)}` : ""}`);
    }
    emit({ type: "result", ok: submissionSucceeded(submission.status), submission });
  } finally {
    session.dispose();
  }
}
