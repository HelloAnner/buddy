import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Type } from "typebox";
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
  model?: string;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
}
export interface Submission { status: string; summary?: string; outputs: Record<string, string> }

const emit = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

export async function runWorker(jobFile: string): Promise<void> {
  const job = JSON.parse(await readFile(jobFile, "utf8")) as WorkerJob;
  let submission: Submission | undefined;
  const submit = defineTool({
    name: "graph_submit",
    label: "Submit Node Result",
    description: "Submit this workflow node's final output files. Paths must be relative to the attempt outbox directory.",
    parameters: Type.Object({
      status: Type.String(),
      summary: Type.Optional(Type.String()),
      outputs: Type.Record(Type.String(), Type.String()),
    }),
    execute: async (_id, params) => {
      submission = params;
      return { content: [{ type: "text", text: "Submission received." }], details: params, terminate: true };
    },
  });
  const skills: Skill[] = job.skills.map(({ id, file }) => ({
    name: id,
    description: `Instructions for ${id}`,
    filePath: file,
    baseDir: resolve(file, ".."),
    sourceInfo: createSyntheticSourceInfo(file, { source: "buddy" }),
    disableModelInvocation: false,
  }));
  const settings = SettingsManager.inMemory({ retry: { enabled: true, maxRetries: 2 } });
  const loader = new DefaultResourceLoader({
    cwd: job.cwd,
    agentDir: job.agentDir,
    settingsManager: settings,
    systemPromptOverride: () => `${job.systemPrompt}\n\nYou are executing one Buddy workflow node. Work only inside the current workspace. Put deliverables in ./outbox and finish by calling graph_submit.`,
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
    tools: [...job.tools, "graph_submit"],
    customTools: [submit],
    resourceLoader: loader,
    sessionManager: SessionManager.inMemory(job.cwd),
    settingsManager: settings,
  });
  session.subscribe((event) => {
    if (event.type === "tool_execution_start") emit({ type: "activity", activity: `Running ${event.toolName}` });
    if (event.type === "tool_execution_end") emit({ type: "activity", activity: `${event.toolName} ${event.isError ? "failed" : "completed"}` });
  });
  try {
    await session.prompt(job.prompt);
    if (!submission) {
      emit({ type: "activity", activity: "Requesting required structured submission" });
      await session.prompt("The node is not complete until you write its output files and call graph_submit. Do that now; do not answer with prose only.");
    }
    if (!submission) {
      const last = [...session.messages].reverse().find((message) => message.role === "assistant");
      throw new Error(`Agent finished without calling graph_submit${session.agent.state.errorMessage ? `: ${session.agent.state.errorMessage}` : last ? `: ${JSON.stringify(last)}` : ""}`);
    }
    emit({ type: "result", ok: submission.status === "success", submission });
  } finally {
    session.dispose();
  }
}
