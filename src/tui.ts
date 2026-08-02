import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  Input, Key, matchesKey, ProcessTerminal, TUI, truncateToWidth, visibleWidth, wrapTextWithAnsi,
  type Component,
} from "@earendil-works/pi-tui";
import type { BuddyDb, EventRow, NodeRow } from "./db.ts";
import type { DefinitionStore, GraphDefinition } from "./definitions.ts";
import type { ActivityListener, RunInput } from "./scheduler.ts";

const ui = {
  accent: (s: string) => `\x1b[36m${s}\x1b[39m`, success: (s: string) => `\x1b[32m${s}\x1b[39m`,
  error: (s: string) => `\x1b[31m${s}\x1b[39m`, warning: (s: string) => `\x1b[33m${s}\x1b[39m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[22m`, bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
};
const symbols: Record<string, string> = { PENDING: "○", RUNNING: "◉", WAITING_APPROVAL: "!", SUCCEEDED: "●", FAILED: "×", SKIPPED: "–", CANCELED: "–" };
const activeStatuses = new Set(["PENDING", "RUNNING"]);
type Screen = "picker" | "inputs" | "run" | "result" | "details" | "logs" | "artifacts" | "help" | "cancel" | "approve";

export interface TuiActions {
  start(graphId: string, inputs: Record<string, RunInput>, onEvent: ActivityListener): Promise<{ runId: string; execution: Promise<void> }>;
  cancel(runId: string): Promise<void>;
  decide(runId: string, decision: "APPROVED" | "REJECTED" | "CHANGES_REQUESTED"): Promise<void>;
}
export interface TuiOptions { graphId?: string; preset?: Record<string, RunInput>; attachRunId?: string; attachGraph?: GraphDefinition }

export function topologicalStages(graph: GraphDefinition): string[][] {
  const remaining = new Set(Object.keys(graph.nodes)); const completed = new Set<string>(); const stages: string[][] = [];
  while (remaining.size) {
    const stage = [...remaining].filter((id) => (graph.nodes[id].dependsOn ?? []).every((dep) => completed.has(dep)));
    if (!stage.length) throw new Error("Graph contains a cycle");
    stages.push(stage); for (const id of stage) { remaining.delete(id); completed.add(id); }
  }
  return stages;
}
function paint(status: string, text: string) {
  return status === "SUCCEEDED" ? ui.success(text) : ["FAILED", "REJECTED"].includes(status) ? ui.error(text) : status === "RUNNING" ? ui.accent(text) : ["CANCELED", "WAITING_APPROVAL", "CHANGES_REQUESTED"].includes(status) ? ui.warning(text) : ui.dim(text);
}
function pad(text: string, width: number) { const value = truncateToWidth(text, width, ""); return value + " ".repeat(Math.max(0, width - visibleWidth(value))); }
function duration(start?: string | null, end?: string | null) {
  if (!start) return "—"; const ms = Math.max(0, new Date(end ?? Date.now()).getTime() - new Date(start).getTime());
  const seconds = Math.floor(ms / 1000); return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
function eventText(event: EventRow) {
  let data: Record<string, unknown> = {}; try { data = JSON.parse(event.data); } catch {}
  const detail = data.activity ?? data.tool ?? data.summary ?? data.error ?? (typeof data.text === "string" ? data.text.slice(0, 80) : undefined);
  return `${event.created_at.slice(11, 19)}  ${event.node_id ? `${event.node_id}  ` : ""}${event.type}${detail ? `  ${detail}` : ""}`;
}

class BuddyTuiApp implements Component {
  screen: Screen; selected = 0; search = ""; searchMode = false; inputValues: Record<string, RunInput>; editing = false;
  editor = new Input(); graph?: GraphDefinition; runId?: string; busy = false; message = ""; preview = ""; owned = true;
  approvalDecision?: "APPROVED" | "REJECTED" | "CHANGES_REQUESTED";
  constructor(
    readonly tui: TUI, readonly db: BuddyDb, readonly store: DefinitionStore,
    readonly workflows: GraphDefinition[], readonly actions: TuiActions, readonly close: () => void,
    readonly options: TuiOptions,
  ) {
    const attachedStatus = options.attachRunId ? db.getRun(options.attachRunId)?.status : undefined;
    this.screen = options.attachRunId ? (attachedStatus && !activeStatuses.has(attachedStatus) ? "result" : "run") : options.graphId ? "inputs" : "picker";
    this.inputValues = { ...(options.preset ?? {}) }; this.runId = options.attachRunId; this.graph = options.attachGraph;
    this.owned = !options.attachRunId;
    if (options.graphId) this.graph = workflows.find((graph) => graph.id === options.graphId);
    this.editor.onSubmit = (value) => this.finishEdit(value);
    this.editor.onEscape = () => { this.editing = false; this.request(); };
  }
  invalidate() { this.editor.invalidate(); }
  private request() { this.tui.requestRender(); }
  private workflowList() { const q = this.search.toLowerCase(); return this.workflows.filter((g) => !q || `${g.id} ${g.name ?? ""}`.toLowerCase().includes(q)); }
  private nodes() { return this.runId ? this.db.listNodes(this.runId) : []; }
  private selectedNode() { return this.nodes()[this.selected]; }
  private inputFields() { return Object.entries(this.graph?.inputs ?? {}); }
  private beginEdit() {
    const field = this.inputFields()[this.selected]; if (!field) return;
    this.editing = true; this.editor.setValue(this.inputValues[field[0]]?.value ?? ""); this.request();
  }
  private finishEdit(value: string) {
    const field = this.inputFields()[this.selected]; if (field && value) this.inputValues[field[0]] = { kind: field[1].type === "file" ? "file" : "string", value };
    else if (field) delete this.inputValues[field[0]];
    this.editing = false; this.request();
  }
  private validateInputs() {
    for (const [name, spec] of this.inputFields()) {
      const input = this.inputValues[name]; if (spec.required && !input && spec.default === undefined) return `Missing required input: ${name}`;
      if (input?.kind === "file" && !existsSync(input.value)) return `File does not exist: ${input.value}`;
    }
  }
  private async startRun() {
    const error = this.validateInputs(); if (error) { this.message = error; return this.request(); }
    if (!this.graph || this.busy) return; this.busy = true; this.message = "Creating Run…"; this.request();
    try {
      const started = await this.actions.start(this.graph.id, this.inputValues, (event) => {
        if (["run.succeeded", "run.failed", "run.canceled", "run.waiting_approval"].includes(event.type)) this.screen = "result";
        this.request();
      });
      this.runId = started.runId; this.screen = "run"; this.selected = 0; this.message = "";
      this.tui.terminal.setTitle(`Buddy · ${this.graph.name ?? this.graph.id}`); this.request();
      started.execution.catch(() => {}).finally(() => { this.tui.terminal.setProgress(false); this.request(); });
      this.tui.terminal.setProgress(true);
    } catch (error) { this.message = error instanceof Error ? error.message : String(error); }
    finally { this.busy = false; this.request(); }
  }
  async handleInput(data: string) {
    if (this.editing) return this.editor.handleInput(data);
    if (this.screen === "picker") return this.handlePicker(data);
    if (this.screen === "inputs") return this.handleInputs(data);
    if (this.screen === "run") return this.handleRun(data);
    if (this.screen === "result") return this.handleResult(data);
    if (this.screen === "approve") {
      if (data.toLowerCase() === "y" && this.runId && this.approvalDecision) {
        try {
          await this.actions.decide(this.runId, this.approvalDecision); this.message = "Decision recorded.";
          if (activeStatuses.has(this.db.getRun(this.runId)?.status ?? "")) { this.owned = true; this.screen = "run"; }
          else this.screen = "result";
        } catch (error) { this.message = error instanceof Error ? error.message : String(error); this.screen = "result"; }
      } else if (data.toLowerCase() === "n" || matchesKey(data, Key.escape)) this.screen = "result";
      return this.request();
    }
    if (this.screen === "cancel") {
      if (data.toLowerCase() === "y" && this.runId) { await this.actions.cancel(this.runId); this.screen = "run"; }
      else if (data.toLowerCase() === "n" || matchesKey(data, Key.escape)) this.screen = "run";
      return this.request();
    }
    if (this.screen === "artifacts" && this.preview && (matchesKey(data, Key.escape) || data === "q")) { this.preview = ""; return this.request(); }
    if (matchesKey(data, Key.escape) || data === "q") { this.screen = "run"; this.preview = ""; return this.request(); }
    if (this.screen === "details" && data === "l") this.screen = "logs";
    else if (this.screen === "details" && data === "o") { this.screen = "artifacts"; this.selected = 0; }
    else if (this.screen === "artifacts" && matchesKey(data, Key.enter)) await this.previewArtifact();
    else this.move(data, this.screen === "logs" ? this.events().length : this.db.listArtifacts(this.runId!, this.selectedNode()?.node_id).length);
  }
  private handlePicker(data: string) {
    if (this.searchMode) {
      if (matchesKey(data, Key.escape) || matchesKey(data, Key.enter)) this.searchMode = false;
      else if (matchesKey(data, Key.backspace)) this.search = this.search.slice(0, -1);
      else if (data.length === 1 && data >= " ") this.search += data;
      this.selected = 0; return this.request();
    }
    if (data === "/") { this.searchMode = true; return this.request(); }
    if (matchesKey(data, Key.escape) || data === "q") return this.close();
    const list = this.workflowList(); this.move(data, list.length);
    if (matchesKey(data, Key.enter) && list[this.selected]) { this.graph = list[this.selected]; this.screen = "inputs"; this.selected = 0; }
    this.request();
  }
  private handleInputs(data: string) {
    if (matchesKey(data, Key.escape)) { if (this.options.graphId) this.close(); else { this.screen = "picker"; this.selected = 0; } return this.request(); }
    this.move(data, this.inputFields().length);
    if (matchesKey(data, Key.enter)) this.beginEdit();
    if (matchesKey(data, Key.ctrl("r"))) void this.startRun();
    this.request();
  }
  private handleRun(data: string) {
    const run = this.runId ? this.db.getRun(this.runId) : undefined;
    if (data === "q") {
      if (!this.owned || !activeStatuses.has(run?.status ?? "")) this.close();
      else this.message = "Run is active. Use Ctrl+C to cancel; this terminal owns the Worker.";
    } else if (matchesKey(data, Key.ctrl("c")) && this.owned && activeStatuses.has(run?.status ?? "")) this.screen = "cancel";
    else if (matchesKey(data, Key.enter)) this.screen = "details";
    else if (data === "l") { this.screen = "logs"; this.selected = Math.max(0, this.events().length - 1); }
    else if (data === "o") { this.screen = "artifacts"; this.selected = 0; }
    else if (data === "?") this.screen = "help";
    else this.move(data, this.nodes().length);
    this.request();
  }
  private handleResult(data: string) {
    const run = this.db.getRun(this.runId!);
    if (data === "q" || matchesKey(data, Key.escape)) this.close();
    else if (data === "l") { this.screen = "logs"; this.selected = Math.max(0, this.events().length - 1); }
    else if (data === "o" || matchesKey(data, Key.enter)) {
      const nodes = this.nodes(); const terminals = new Set(Object.keys(this.graph!.nodes).filter((id) => !Object.values(this.graph!.nodes).some((node) => (node.dependsOn ?? []).includes(id))));
      this.selected = Math.max(0, nodes.findIndex((node) => terminals.has(node.node_id))); this.screen = "artifacts";
    } else if (run?.status === "WAITING_APPROVAL" && ["a", "r", "c"].includes(data.toLowerCase())) {
      this.approvalDecision = data.toLowerCase() === "a" ? "APPROVED" : data.toLowerCase() === "r" ? "REJECTED" : "CHANGES_REQUESTED";
      this.screen = "approve";
    } else if (data === "?") this.screen = "help";
    this.request();
  }
  private move(data: string, count: number) {
    if (matchesKey(data, Key.up) || data === "k") this.selected = Math.max(0, this.selected - 1);
    if (matchesKey(data, Key.down) || data === "j") this.selected = Math.min(Math.max(0, count - 1), this.selected + 1);
  }
  private events() { return this.runId ? this.db.listEvents(this.runId) : []; }
  private async previewArtifact() {
    const artifact = this.db.listArtifacts(this.runId!, this.selectedNode()?.node_id)[this.selected]; if (!artifact) return;
    try { const text = await readFile(artifact.path, "utf8"); this.preview = text.slice(0, 20_000); }
    catch { this.preview = "Binary artifact; preview unavailable."; } this.request();
  }
  render(width: number): string[] {
    try {
      const lines = this.screen === "picker" ? this.renderPicker(width) : this.screen === "inputs" ? this.renderInputs(width)
        : this.screen === "run" ? this.renderRun(width) : this.screen === "result" ? this.renderResult(width)
          : this.screen === "details" ? this.renderDetails(width) : this.screen === "logs" ? this.renderLogs(width)
            : this.screen === "artifacts" ? this.renderArtifacts(width) : this.screen === "cancel" ? this.renderCancel(width)
              : this.screen === "approve" ? this.renderApproval(width) : this.renderHelp(width);
      const height = Math.max(4, this.tui.terminal.rows - 1);
      const rendered = lines.slice(0, height).map((line) => truncateToWidth(line, width, ""));
      while (rendered.length < height) rendered.push("");
      return rendered;
    } catch (error) { return [ui.error(error instanceof Error ? error.message : String(error))]; }
  }
  private title(text: string, subtitle?: string) { return [ui.accent(ui.bold("Buddy")), ui.bold(text), subtitle ? ui.dim(subtitle) : "", ""]; }
  private renderPicker(width: number) {
    const list = this.workflowList(); const lines = this.title("Select a Workflow", this.searchMode ? `Search: ${this.search}█` : this.search ? `Filter: ${this.search}` : undefined);
    if (!list.length) lines.push(ui.warning("No matching Workflows."));
    for (const [index, graph] of list.entries()) lines.push(`${index === this.selected ? ui.accent(">") : " "} ${index === this.selected ? ui.accent(graph.name ?? graph.id) : graph.name ?? graph.id}  ${ui.dim(`${graph.id} · v${graph.version} · ${Object.keys(graph.nodes).length} nodes`)}`);
    lines.push("", ui.dim("↑↓/jk navigate   enter select   / search   q quit")); return lines;
  }
  private renderInputs(width: number) {
    const lines = this.title(this.graph?.name ?? "Run Inputs", "Configure this Run, then press Ctrl+R"); const fields = this.inputFields();
    if (!fields.length) lines.push(ui.dim("This Workflow has no inputs."));
    for (const [index, [name, spec]] of fields.entries()) {
      const marker = index === this.selected ? ui.accent(">") : " "; const value = this.inputValues[name]?.value ?? (spec.default === undefined ? "—" : String(spec.default));
      lines.push(`${marker} ${pad(name, Math.min(24, Math.floor(width / 3)))} ${index === this.selected ? ui.accent(value) : value} ${spec.required ? ui.warning("required") : ui.dim("optional")}`);
      if (index === this.selected && this.editing) lines.push(`  ${this.editor.render(Math.max(10, width - 4))[0] ?? ""}`);
    }
    const error = this.validateInputs(); lines.push("", error ? ui.error(`× ${error}`) : ui.success("✓ Inputs valid"));
    if (this.message) lines.push(ui.warning(this.message));
    lines.push("", ui.dim("↑↓/jk select   enter edit   ctrl+r run   esc back")); return lines;
  }
  private renderRun(width: number) {
    const run = this.db.getRun(this.runId!)!; const nodes = this.nodes(); const selected = nodes[this.selected] ?? nodes[0];
    const succeeded = nodes.filter((node) => node.status === "SUCCEEDED").length;
    const lines = this.title(this.graph?.name ?? run.graph_id, `${paint(run.status, run.status)} · ${this.runId}`);
    const stages = topologicalStages(this.graph!); const left: string[] = [];
    stages.forEach((stage, index) => {
      left.push(ui.dim(`Stage ${index + 1}`));
      for (const id of stage) { const row = nodes.find((node) => node.node_id === id)!; const rowIndex = nodes.indexOf(row); left.push(`${rowIndex === this.selected ? ui.accent(">") : " "} ${paint(row.status, symbols[row.status] ?? "?")} ${rowIndex === this.selected ? ui.accent(id) : id}`); }
    });
    if (width < 90 || !selected) lines.push(...left);
    else {
      const split = Math.floor(width * 0.52); const details = [ui.bold(selected.node_id), `Status    ${paint(selected.status, selected.status)}`, `Agent     ${selected.agent_id}`, `Attempt   ${selected.attempt}`, `Elapsed   ${duration(selected.started_at, selected.finished_at)}`, `Activity  ${selected.activity ?? "Waiting"}`, selected.error ? ui.error(`Error     ${selected.error}`) : ""];
      for (let i = 0; i < Math.max(left.length, details.length); i++) lines.push(`${pad(left[i] ?? "", split)}│ ${details[i] ?? ""}`);
    }
    lines.push("", ui.dim(`Progress ${succeeded}/${nodes.length} · Elapsed ${duration(run.started_at, run.finished_at)}`));
    if (this.message) lines.push(ui.warning(this.message));
    lines.push(ui.dim(`${!activeStatuses.has(run.status) || !this.owned ? "q quit   " : ""}↑↓/jk node   enter details   l logs   o artifacts   ? help${this.owned && activeStatuses.has(run.status) ? "   ctrl+c cancel" : ""}`)); return lines;
  }
  private renderResult(width: number) {
    const run = this.db.getRun(this.runId!)!; const nodes = this.nodes(); const dependedOn = new Set(Object.values(this.graph!.nodes).flatMap((node) => node.dependsOn ?? []));
    const terminalNodes = nodes.filter((node) => !dependedOn.has(node.node_id) || node.status === "FAILED"); const lines = this.title(run.status === "WAITING_APPROVAL" ? "Result — Approval Required" : "Run Result", `${paint(run.status, run.status)} · ${this.runId}`);
    lines.push(ui.bold("Original Request"));
    const inputs = Object.entries(this.inputValues); lines.push(...(inputs.length ? inputs.flatMap(([name, input]) => [`  ${ui.dim(name)}`, ...wrapTextWithAnsi(`    ${input.value}`, Math.max(20, width - 4))]) : [ui.dim("  No Run inputs")]), "");
    if (run.error) lines.push(ui.error(`Execution error: ${run.error}`), "");
    lines.push(ui.bold("Final Conclusions"));
    for (const node of terminalNodes) {
      lines.push(`  ${paint(node.status, symbols[node.status] ?? "?")} ${ui.bold(node.node_id)}  ${node.model ?? "default"}`);
      if (node.decision) lines.push(`    Recommendation: ${node.decision === "approve" ? ui.success("APPROVE") : node.decision === "reject" ? ui.error("REJECT") : ui.warning("CHANGES REQUIRED")}`);
      lines.push(...wrapTextWithAnsi(`    ${node.summary ?? node.error ?? "No summary submitted."}`, Math.max(20, width - 4)));
      const submitted = [...this.events()].reverse().find((event) => event.node_id === node.node_id && event.type === "node.submitted");
      if (submitted) {
        try { const data = JSON.parse(submitted.data) as { findings?: Array<{ severity: string; title: string; evidence?: string }> }; for (const finding of data.findings ?? []) lines.push(`    ${finding.severity.toUpperCase()}  ${finding.title}${finding.evidence ? ` — ${finding.evidence}` : ""}`); } catch {}
      }
    }
    const artifacts = this.db.listArtifacts(this.runId!); lines.push("", ui.bold(`Artifacts (${artifacts.length})`), ...artifacts.slice(0, 6).map((artifact) => `  ${artifact.node_id}/${artifact.name}  ${artifact.size} B`));
    const gates = this.db.listApprovalGates(this.runId!); if (gates.length) lines.push("", ui.bold("Approval Gates"), ...gates.map((gate) => `  ${paint(gate.status, gate.status)}  ${gate.node_id}  ${gate.title}${gate.actor ? `  by ${gate.actor}` : ""}`));
    const approval = this.db.getApproval(this.runId!); if (approval) lines.push("", ui.bold("Final Human Decision"), `  ${approval.decision} by ${approval.actor}`, approval.comment ? `  ${approval.comment}` : "");
    if (this.message) lines.push("", ui.warning(this.message));
    lines.push("", run.status === "WAITING_APPROVAL" ? ui.warning("a approve   r reject   c request changes") : "", ui.dim("enter/o artifacts   l evidence log   ? help   q quit")); return lines;
  }
  private renderDetails(width: number) {
    const node = this.selectedNode(); if (!node) return this.title("Node Details"); const attempts = this.db.listAttempts(this.runId!, node.node_id); const artifacts = this.db.listArtifacts(this.runId!, node.node_id); const events = this.events().filter((event) => event.node_id === node.node_id).slice(-8);
    const lines = this.title(node.node_id, `${paint(node.status, node.status)} · ${node.agent_id}`);
    lines.push(`Model      ${node.model ?? "default"}`, `Attempt    ${node.attempt}`, `Elapsed    ${duration(node.started_at, node.finished_at)}`, `Activity   ${node.activity ?? "—"}`, `Summary    ${node.summary ?? "—"}`, `Decision   ${node.decision ?? "—"}`);
    if (node.error) lines.push(ui.error(`Error      ${node.error}`));
    lines.push("", ui.bold("Attempts"), ...attempts.map((a) => `  ${a.number}  ${paint(a.status, a.status)}  ${duration(a.started_at, a.finished_at)}${a.error ? `  ${a.error}` : ""}`));
    lines.push("", ui.bold("Outputs"), ...(artifacts.length ? artifacts.map((a) => `  ${a.name}  ${a.size} B  ${a.sha256.slice(0, 12)}…`) : [ui.dim("  None yet")]));
    lines.push("", ui.bold("Recent activity"), ...events.map((event) => `  ${eventText(event)}`), "", ui.dim("esc back   l logs   o artifacts")); return lines;
  }
  private renderLogs(width: number) {
    const events = this.events(); const max = Math.max(5, this.tui.terminal.rows - 8); const start = Math.max(0, Math.min(this.selected - max + 1, events.length - max));
    const selected = events[this.selected]; let detail: string[] = [];
    if (selected) { try { detail = wrapTextWithAnsi(JSON.stringify(JSON.parse(selected.data), null, 2), Math.max(20, width - 4)).slice(0, 10); } catch {} }
    return [...this.title("Execution Evidence", `${events.length} durable events`), ...events.slice(start, start + max).map((event, i) => `${start + i === this.selected ? ui.accent(">") : " "} ${eventText(event)}`), "", ui.bold("Selected event"), ...detail, "", ui.dim("↑↓/jk scroll   esc back")];
  }
  private renderArtifacts(width: number) {
    const node = this.selectedNode(); const artifacts = this.db.listArtifacts(this.runId!, node?.node_id); const lines = this.title("Artifacts", node?.node_id);
    if (this.preview) lines.push(...wrapTextWithAnsi(this.preview, width - 2), "", ui.dim("esc back"));
    else {
      lines.push(...(artifacts.length ? artifacts.map((a, i) => `${i === this.selected ? ui.accent(">") : " "} ${a.name}  ${ui.dim(`${a.media_type ?? "file"} · ${a.size} B · ${a.sha256.slice(0, 12)}…`)}`) : [ui.dim("No artifacts for this Node.")]));
      lines.push("", ui.dim("↑↓/jk select   enter preview   esc back"));
    } return lines;
  }
  private renderCancel(width: number) { return [...this.title("Cancel Run?", "This stops the active Worker and marks pending Nodes canceled."), ui.warning("Press y to cancel, n or esc to continue."), ""]; }
  private renderApproval(width: number) { return [...this.title(`${this.approvalDecision?.replaceAll("_", " ")} this Run?`, "This durable human decision is written to the audit log."), ui.warning("Press y to confirm, n or esc to continue."), ""]; }
  private renderHelp(width: number) { return [...this.title("Keyboard Help"), "↑↓ / j k    Select or scroll", "enter        Open or edit", "l            Run event log", "o            Node artifacts", "?            This help", "esc          Back", "q            Quit when observing or complete", "ctrl+c       Confirm cancellation (owner only)", "a/r/c        Approve, reject, or request changes", "", ui.dim("esc back")]; }
}

export async function runTui(db: BuddyDb, store: DefinitionStore, actions: TuiActions, options: TuiOptions = {}): Promise<void> {
  const ids = await store.list("graph"); const workflows = await Promise.all(ids.map((id) => store.load("graph", id)));
  if (options.attachRunId && !options.preset) {
    const manifest = JSON.parse(await readFile(`${store.home}/runtime/runs/${options.attachRunId}/inputs.json`, "utf8")) as Record<string, { kind: "string" | "file"; value?: string; path?: string }>;
    options.preset = Object.fromEntries(Object.entries(manifest).map(([name, input]) => [name, { kind: input.kind, value: input.value ?? `${store.home}/runtime/runs/${options.attachRunId}/${input.path}` }]));
  }
  if (!workflows.length && !options.attachGraph) throw new Error("No workflows installed. Use buddy workflow create --file <graph.json>");
  if (options.graphId && !workflows.some((graph) => graph.id === options.graphId)) throw new Error(`Unknown workflow: ${options.graphId}`);
  const terminal = new ProcessTerminal(); const tui = new TUI(terminal); let resolve!: () => void; let stopped = false;
  const closed = new Promise<void>((done) => { resolve = done; });
  const stop = () => {
    if (stopped) return; stopped = true; tui.stop(); terminal.setTitle(""); terminal.write("\x1b[?1049l"); resolve();
  };
  const app = new BuddyTuiApp(tui, db, store, workflows, actions, stop, options);
  terminal.write("\x1b[?1049h\x1b[2J\x1b[H");
  tui.addChild(app); tui.setFocus(app); tui.start();
  const poll = setInterval(() => tui.requestRender(), 750);
  try { await closed; } finally { clearInterval(poll); stop(); }
}
